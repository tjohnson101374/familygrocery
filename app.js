import { ref, onValue, push, remove, set, update, runTransaction }
  from "https://www.gstatic.com/firebasejs/10.12.0/firebase-database.js";
import { db, recipesDb } from "./firebase-init.js";
import { RECIPES } from "./recipes.js";
import { family, familyId, FAMILIES, recipeOwner } from "./family-config.js";

// Page title and header come from the family's config.
document.title = family.name;
document.getElementById("app-title").textContent = `🏡 ${family.name}`;
if (!family.features.trips) {
  // No Trips tab (below) and no Trip Mode toggle in the meal planner.
  document.querySelector(".trip-toggle-bar")?.classList.add("hidden");
}

// ────────────────────────────────────────────────────────────────
// VACATIONS — self-service trip dashboards, fully managed from
// inside the app (Trips tab). Each vacation's dashboard is a
// complete, self-contained HTML file (its own CSS/JS), stored as
// plain text in Firebase and rendered in an isolated iframe so it
// can never clash with the grocery app's own styles.
//
// Adding, removing, and switching between trips all happens via
// the "+ Add Trip" / "🗑️ Remove" buttons in the Trips tab — no code
// edits needed. Firebase is the sole source of truth; there is no
// seed data in the code.
// ────────────────────────────────────────────────────────────────

let VACATIONS         = [];   // populated live from Firebase
let activeVacationId  = null;
let currentIframeVacationId = null;

function lightenColor(hex, amt = 0.88) {
  const c = (hex || "#1F5C73").replace("#", "");
  const num = parseInt(c, 16) || 0x1F5C73;
  let r = (num >> 16) & 255, g = (num >> 8) & 255, b = num & 255;
  r = Math.round(r + (255 - r) * amt);
  g = Math.round(g + (255 - g) * amt);
  b = Math.round(b + (255 - b) * amt);
  return `rgb(${r},${g},${b})`;
}

onValue(ref(db, "vacations"), snap => {
  const val = snap.val() || {};
  VACATIONS = Object.entries(val).map(([id, v]) => ({ id, ...v }));
  if (!activeVacationId || !VACATIONS.find(v => v.id === activeVacationId)) {
    activeVacationId = VACATIONS[0]?.id || null;
  }
  renderTabs();
  if (activeStore === "trip") renderVacations();
});

// ── Constants ────────────────────────────────────────────────────
const STORES = [
  { id:"shopping", name:"Grocery List",   emoji:"🛒", color:"#CC0000", light:"#fff5f5", mergedIds:["target","walmart","shopping"] },
  { id:"costco",   name:"Costco",         emoji:"📦", color:"#005DAA", light:"#f0f5ff", mergedIds:["costco"] },
  { id:"hardware", name:"Hardware Store", emoji:"🔨", color:"#F96302", light:"#fff5ee", mergedIds:["homedepot","lowes","hardware"] },
  { id:"other",    name:"Other",          emoji:"🛍️", color:"#5a5a5a", light:"#f7f7f7", mergedIds:["other"] },
];
const MEALS_COLOR = "#2E7D32";
const MEALS_LIGHT = "#f1f8f1";

const PLANNING_TABS = [
  { id: "meals",     name: "Meals",     emoji: "🍽️", color: "#2E7D32", light: "#f1f8f1" },
  { id: "christmas", name: "Christmas", emoji: "🎄", color: "#C41E3A", light: "#fff5f6" },
  { id: "recipes",   name: "Recipes",   emoji: "📖", color: "#B96C25", light: "#fdf4ea" },
  { id: "freezer",   name: "Freezer",   emoji: "🧊", color: "#2A7FA8", light: "#eef6fa" },
  { id: "trip",      name: "Trips",     emoji: "🧳", color: "#1F5C73", light: "#eef4f6" },
].filter(t => (t.id !== "trip" || family.features.trips) && (t.id !== "freezer" || family.features.freezer));
let activeSection = "shopping"; // "shopping" | "planning"

const CHRISTMAS_MEMBERS = family.members.map(({ id, name, emoji }) => ({ id, name, emoji }));
const XMAS_COLOR = "#C41E3A";
const XMAS_LIGHT = "#fff5f6";

const DEFAULT_FAVORITES = {
  shopping: ["Milk","Eggs","Bread","Butter","Chicken","Ground Beef","Rice","Pasta","Toothpaste","Shampoo","Paper Towels","Laundry Detergent","Dish Soap","Toilet Paper","Trash Bags","Cereal","Orange Juice"],
  costco:   ["Olive Oil","Kirkland Water","Protein Bars","Toilet Paper (bulk)","Chicken Breast","Salmon","Mixed Nuts","Coffee"],
  hardware: ["Light Bulbs","AA Batteries","Duct Tape","WD-40","Extension Cord","Air Filter","Caulk","Sand Paper","PVC Pipe","Paint Brush","Screws","Mulch","Garden Hose","Zip Ties"],
  other:    ["Stamps","Batteries","Pens","Notebook","Tape"],
};

// ── State ────────────────────────────────────────────────────────
let activeStore        = "shopping";
let showFavs           = false;
let lists              = {};
let favorites          = {};   // populated live from Firebase
let toastTimer         = null;
let editingFav         = null;
// Meal planner
let mealPlanData       = {};
let tripActive         = false;
let currentWeekStart   = getMonday(new Date());
let mealModalCtx       = null;
let selectedModalStore = "shopping";
// Christmas
let activeMember       = family.members[0].id;
let christmasData      = {};

// ── Firebase: grocery lists ──────────────────────────────────────
const ALL_IDS = ["shopping","target","walmart","costco","hardware","homedepot","lowes","other"];
ALL_IDS.forEach(id => { lists[id] = {}; });
renderTabs();
renderAddBar();
ALL_IDS.forEach(id => {
  onValue(ref(db, `lists/${id}`), snap => { lists[id] = snap.val() || {}; render(); });
});

// ── Firebase: meal plan ──────────────────────────────────────────
onValue(ref(db, "mealplan"), snap => {
  mealPlanData = snap.val() || {};
  tripActive   = mealPlanData?.trip?.config?.active === true;
  if (activeStore === "meals") {
    const focused = document.activeElement;
    if (!focused || !focused.classList.contains("meal-input")) renderMeals();
    else syncTripToggleUI();
  }
});

// ── Firebase: christmas ──────────────────────────────────────────
onValue(ref(db, "christmas"), snap => {
  christmasData = snap.val() || {};
  if (activeStore === "christmas") renderChristmasItems();
});

// ── Firebase: favorites ──────────────────────────────────────────
// Favorites used to live in localStorage, which meant every device
// had its own set. They now live in Firebase so the phones and the
// kitchen tablet all share one list. The first device to run this
// migrates whatever was in localStorage up to Firebase, so nothing
// anyone had curated gets lost.
let favoritesSeeded = false;

function normalizeFavs(val) {
  const out = {};
  Object.entries(val || {}).forEach(([storeId, arr]) => {
    out[storeId] = Array.isArray(arr)
      ? arr.filter(x => x != null)
      : Object.values(arr || {});
  });
  return out;
}

onValue(ref(db, "favorites"), snap => {
  const val = snap.val();
  if (!val && !favoritesSeeded) {
    favoritesSeeded = true;
    let local = null;
    try { local = JSON.parse(localStorage.getItem("fam-favs-v2") || "null"); } catch (e) {}
    set(ref(db, "favorites"), local || DEFAULT_FAVORITES);
    return;
  }
  favorites = normalizeFavs(val);
  if (!isSpecialTab()) { renderFavs(); renderAddBar(); }
});

// ── Helpers ──────────────────────────────────────────────────────
function isSpecialTab() { return activeStore === "meals" || activeStore === "christmas" || activeStore === "trip" || activeStore === "recipes" || activeStore === "freezer"; }

function saveFavs() { set(ref(db, "favorites"), favorites); }

function showToast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 2200);
}

function getItems(storeId) {
  const store = STORES.find(s => s.id === storeId);
  const ids   = store?.mergedIds || [storeId];
  const items = [];
  ids.forEach(id => {
    Object.entries(lists[id] || {}).forEach(([key, val]) => {
      if (val?.text) items.push({ key, text: val.text, sourceId: id, checked: val.checked || false, qty: Math.max(1, Math.floor(Number(val.qty)) || 1) });
    });
  });
  return items;
}

function safeLink(url) {
  if (!url) return "#";
  return (url.startsWith("http://") || url.startsWith("https://")) ? url : "https://" + url;
}

// ── Date helpers ─────────────────────────────────────────────────
function getMonday(d) {
  const date = new Date(d);
  const day  = date.getDay();
  date.setDate(date.getDate() + (day === 0 ? -6 : 1 - day));
  date.setHours(0, 0, 0, 0);
  return date;
}
function localDateStr(d) {
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
}
function displayDate(d) {
  return d.toLocaleDateString("en-US", { weekday:"short", month:"short", day:"numeric" });
}
function isToday(d) {
  const t = new Date();
  return d.getFullYear()===t.getFullYear() && d.getMonth()===t.getMonth() && d.getDate()===t.getDate();
}

// ── Render: tabs ─────────────────────────────────────────────────
function renderSectionSwitcher() {
  const el = document.getElementById("section-switcher");
  el.innerHTML = "";
  const sections = [
    { id: "shopping", label: "🛒 Shopping" },
    { id: "planning", label: "📋 Planning" },
  ];
  sections.forEach(s => {
    const btn = document.createElement("button");
    btn.className = "section-btn" + (activeSection === s.id ? " active" : "");
    btn.textContent = s.label;
    // The Recipes tab lives under Planning, so flag new recipes up here too.
    const fresh = s.id === "planning" && activeStore !== "recipes" ? unseenRecipeCount() : 0;
    if (fresh > 0) {
      const dot = document.createElement("span");
      dot.className   = "badge";
      dot.style.cssText = "background:#B96C25;margin-left:6px";
      dot.textContent = fresh;
      btn.appendChild(dot);
    }
    btn.onclick = () => {
      if (activeSection === s.id) return;
      activeSection = s.id;
      activeStore = s.id === "shopping" ? STORES[0].id : PLANNING_TABS[0].id;
      showFavs = false;
      render();
    };
    el.appendChild(btn);
  });
}

function renderTabs() {
  renderSectionSwitcher();
  const container = document.getElementById("store-tabs");
  container.innerHTML = "";

  const tabSet = activeSection === "shopping" ? STORES : PLANNING_TABS;
  tabSet.forEach(s => {
    const count    = activeSection === "shopping" ? getItems(s.id).filter(i => !i.checked).length
                   : s.id === "recipes"            ? unseenRecipeCount()
                   : 0;
    const isActive = s.id === activeStore;
    const btn      = document.createElement("button");
    btn.className  = "store-tab" + (isActive ? " active" : "");
    btn.style.color        = isActive ? s.color : "#777";
    btn.style.borderBottom = isActive ? `3px solid ${s.color}` : "3px solid transparent";
    btn.style.background   = isActive ? s.light  : "transparent";
    btn.innerHTML = `<span>${s.emoji}</span><span>${s.name}</span>`
      + (count > 0 ? `<span class="badge" style="background:${s.color}">${count}</span>` : "");
    btn.onclick = () => { activeStore = s.id; showFavs = false; render(); };
    container.appendChild(btn);
  });
}

// ── Render: add bar ───────────────────────────────────────────────
function renderAddBar() {
  const bar = document.getElementById("add-bar");
  if (isSpecialTab()) { bar.classList.add("hidden"); return; }
  bar.classList.remove("hidden");
  const store = STORES.find(s => s.id === activeStore);
  bar.style.background = store.light;
  document.getElementById("add-input").placeholder       = `Add to ${store.name}…`;
  document.getElementById("add-input").style.borderColor = store.color + "40";
  document.getElementById("add-btn").style.background    = store.color;
  const toggle = document.getElementById("fav-toggle");
  toggle.style.border = `1.5px solid ${store.color}50`;
  toggle.style.color  = store.color;
  document.getElementById("fav-toggle-label").textContent = showFavs ? "Hide Favorites" : "Show Favorites";
  document.getElementById("fav-count").textContent = `(${(favorites[activeStore] || []).length})`;
}

// ── Render: favs ──────────────────────────────────────────────────
function renderFavs() {
  if (isSpecialTab()) { document.getElementById("favs-panel").classList.add("hidden"); return; }
  const panel = document.getElementById("favs-panel");
  if (!showFavs) { panel.classList.add("hidden"); return; }
  panel.classList.remove("hidden");
  const store = STORES.find(s => s.id === activeStore);
  document.getElementById("favs-title").textContent         = `⭐ ${store.name} Favorites`;
  document.getElementById("favs-add-btn").style.background  = store.color;
  document.getElementById("favs-new-save").style.background = store.color;
  document.getElementById("favs-new-input").style.borderColor = store.color;
  const chips  = document.getElementById("favs-chips");
  chips.innerHTML = "";
  const favs   = favorites[activeStore] || [];
  const onList = new Set(getItems(activeStore).map(i => i.text.toLowerCase()));
  if (favs.length === 0) {
    chips.innerHTML = `<span style="font-size:13px;color:#ccc;">No favorites yet — add some above!</span>`;
    return;
  }
  favs.forEach((fav, idx) => {
    const already   = onList.has(fav.toLowerCase());
    const isEditing = editingFav?.storeId === activeStore && editingFav?.index === idx;
    if (isEditing) {
      const row = document.createElement("div");
      row.className = "edit-row";
      row.innerHTML = `
        <input class="edit-input" id="edit-fav-input" value="${fav}" style="border:1.5px solid ${store.color};"/>
        <button class="sm-btn" id="edit-fav-save" style="background:${store.color};color:#fff;">✓</button>
        <button class="sm-btn" id="edit-fav-cancel" style="background:#eee;">✕</button>`;
      chips.appendChild(row);
      const inp = document.getElementById("edit-fav-input");
      inp.focus();
      inp.onkeydown = e => { if(e.key==="Enter") saveEditFav(); if(e.key==="Escape"){editingFav=null;renderFavs();} };
      document.getElementById("edit-fav-save").onclick   = saveEditFav;
      document.getElementById("edit-fav-cancel").onclick = () => { editingFav=null; renderFavs(); };
      return;
    }
    const chip = document.createElement("div");
    chip.className  = "fav-chip";
    chip.style.background = already ? "#f0f0f0" : store.light;
    chip.style.border     = `1.5px solid ${already ? "#ddd" : store.color+"50"}`;
    chip.innerHTML = `
      <span class="fav-chip-label${already?" already":""}" style="color:${already?"#bbb":store.color}">${fav}</span>
      <button class="fav-chip-edit">✏️</button>
      <button class="fav-chip-remove">×</button>`;
    if (!already) chip.querySelector(".fav-chip-label").onclick = () => addFromBar(fav);
    chip.querySelector(".fav-chip-edit").onclick   = () => { editingFav={storeId:activeStore,index:idx}; renderFavs(); };
    chip.querySelector(".fav-chip-remove").onclick = () => { favorites[activeStore].splice(idx,1); saveFavs(); renderFavs(); renderAddBar(); };
    chips.appendChild(chip);
  });
}

function saveEditFav() {
  const inp = document.getElementById("edit-fav-input");
  if (!inp?.value.trim()) return;
  favorites[editingFav.storeId][editingFav.index] = inp.value.trim();
  saveFavs(); editingFav = null; renderFavs();
}

// ── Render: grocery list (with check-off) ────────────────────────
function renderList() {
  if (isSpecialTab()) return;
  const store  = STORES.find(s => s.id === activeStore);
  const items  = getItems(activeStore);
  const area   = document.getElementById("list-area");
  area.innerHTML = "";

  if (items.length === 0) {
    area.innerHTML = `<div class="empty-state">
      <div class="empty-emoji">${store.emoji}</div>
      <h3>Nothing needed at ${store.name}</h3>
      <p>Type above or tap a favorite!</p>
    </div>`;
    return;
  }

  // Unchecked first, checked at bottom
  const sorted       = [...items].sort((a, b) => (a.checked ? 1 : 0) - (b.checked ? 1 : 0));
  const needCount    = sorted.filter(i => !i.checked).length;
  const doneCount    = sorted.filter(i =>  i.checked).length;
  let doneLabelAdded = false;

  if (needCount > 0) {
    const lbl = document.createElement("div");
    lbl.className   = "list-label";
    lbl.textContent = `Need to grab · ${needCount}`;
    area.appendChild(lbl);
  }

  sorted.forEach(item => {
    // Insert "Done" section label before first checked item
    if (item.checked && !doneLabelAdded) {
      doneLabelAdded = true;
      const doneHdr = document.createElement("div");
      doneHdr.className   = "list-label";
      doneHdr.style.marginTop = "12px";
      doneHdr.textContent = `Done · ${doneCount}`;
      area.appendChild(doneHdr);
    }

    const row = document.createElement("div");
    row.className = "item-row" + (item.checked ? " item-checked" : "");

    // Circle — filled + ✓ when checked
    const circle = document.createElement("div");
    circle.className = "item-circle";
    circle.style.borderColor = store.color;
    if (item.checked) {
      circle.style.background = store.color;
      const chk = document.createElement("span");
      chk.textContent = "✓";
      chk.style.cssText = "color:#fff;font-size:12px;font-weight:700;line-height:1;pointer-events:none;";
      circle.appendChild(chk);
    }

    // Text
    const textEl = document.createElement("span");
    textEl.className   = "item-text" + (item.checked ? " done" : "");
    textEl.textContent = item.text;
    if (item.qty > 1) {
      const q = document.createElement("span");
      q.className   = "item-qty";
      q.textContent = `×${item.qty}`;
      textEl.appendChild(q);
    }

    // Edit the item's name (stops propagation so row-click doesn't also toggle)
    const editBtn = document.createElement("button");
    editBtn.className   = "edit-btn";
    editBtn.textContent = "✏️";
    editBtn.title       = "Edit";
    editBtn.onclick = e => { e.stopPropagation(); openItemEdit(item); };

    // Move to another store (stops propagation so row-click doesn't also toggle)
    const moveBtn = document.createElement("button");
    moveBtn.className   = "move-btn";
    moveBtn.textContent = "📤";
    moveBtn.title       = "Move to another store";
    moveBtn.onclick = e => { e.stopPropagation(); toggleMoveMenu(moveBtn, item); };

    // Delete (stops propagation so row-click doesn't also toggle)
    const delBtn = document.createElement("button");
    delBtn.className   = "del-btn";
    delBtn.textContent = "🗑️";
    delBtn.onclick = e => { e.stopPropagation(); removeItem(activeStore, item.key, item.sourceId); };

    // Tap row to check / uncheck
    row.onclick = () => toggleCheck(item.sourceId, item.key, item.checked);

    row.appendChild(circle);
    row.appendChild(textEl);
    row.appendChild(editBtn);
    row.appendChild(moveBtn);
    row.appendChild(delBtn);
    area.appendChild(row);
  });
}

function renderTotal() {
  const total = STORES.reduce((a, s) => a + getItems(s.id).filter(i => !i.checked).length, 0);
  document.getElementById("total-label").textContent =
    total === 0 ? "All clear — nothing needed!" : `${total} item${total!==1?"s":""} across all stores`;
}

// ── Render: main ──────────────────────────────────────────────────
function render() {
  const onMeals = activeStore === "meals";
  const onXmas  = activeStore === "christmas";
  const onTrip  = activeStore === "trip";
  const onRecipes = activeStore === "recipes";
  const onFreezer = activeStore === "freezer";
  if (onRecipes) markRecipesSeen();          // opening Recipes clears the "new" badge
  renderTabs();
  renderAddBar();
  renderFavs();
  document.getElementById("list-area").classList.toggle("hidden", onMeals || onXmas || onTrip || onRecipes || onFreezer);
  document.getElementById("meals-area").classList.toggle("hidden", !onMeals);
  document.getElementById("christmas-area").classList.toggle("hidden", !onXmas);
  document.getElementById("vacation-area").classList.toggle("hidden", !onTrip);
  document.getElementById("recipes-area").classList.toggle("hidden", !onRecipes);
  document.getElementById("freezer-area").classList.toggle("hidden", !onFreezer);
  if (onMeals)     renderMeals();
  else if (onXmas) renderChristmas();
  else if (onTrip) renderVacations();
  else if (onRecipes) renderRecipes();
  else if (onFreezer) renderFreezer();
  else             renderList();
  renderTotal();
}


// ── Render: recipes ──────────────────────────────────────────────
// Mood-first browsing: narrow by protein and kind of food, then tap
// straight through to ingredients you can add to the grocery list or
// a night you want to cook it.

// ── Ratings ──────────────────────────────────────────────────────
// One rating per recipe, shared across the family — this is "did we
// like it", not "what does each of us think", and a single number is
// what makes the filter useful.
function ratingOf(r) { return ratings[r.id] || 0; }

function ratingBucket(r) {
  const n = ratingOf(r);
  if (!n)     return "none";
  if (n >= 5) return "5";
  if (n >= 4) return "4";
  return "low";
}

async function setRating(id, stars) {
  const path = `recipeRatings/${id}`;
  if (stars) await set(ref(db, path), stars);
  else       await remove(ref(db, path));
}

function starString(n) {
  return "\u2605".repeat(n) + "\u2606".repeat(5 - n);
}

// ── Time ─────────────────────────────────────────────────────────
// Times on the cards are free text ("8-10 hours", "30-35 minutes",
// "1 hour"). Take the top of any range, since that is the number you
// have to plan around, and total prep + cook.
function parseMinutes(str) {
  if (!str) return 0;
  const re = /(\d+(?:\.\d+)?)\s*\+?\s*(?:[-\u2013]|\bto\b)?\s*(\d+(?:\.\d+)?)?\s*(hour|hr|minute|min)/gi;
  let total = 0, m;
  while ((m = re.exec(String(str)))) {
    const n = parseFloat(m[2] || m[1]);
    total += /^h/i.test(m[3]) ? n * 60 : n;
  }
  return total;
}

function totalMinutes(r) {
  return parseMinutes(r.prep) + parseMinutes(r.cook);
}

function formatMinutes(mins) {
  if (!mins) return "";
  if (mins < 60) return `${Math.round(mins)} min`;
  const h = Math.floor(mins / 60), m = Math.round(mins % 60);
  return m ? `${h} hr ${m} min` : `${h} hr`;
}

// Non-overlapping buckets, so selecting two of them reads as a union
// the same way the other filters do.
function timeBucket(r) {
  const t = totalMinutes(r);
  if (!t)        return "unknown";
  if (t <= 30)   return "quick";
  if (t <= 60)   return "hour";
  if (t <= 180)  return "medium";
  return "long";
}

const RX_FILTERS = [
  { key: "rating", label: "Rating", get: r => ratingBucket(r), options: [
    ["5","\u2605 5"], ["4","\u2605 4"], ["low","\u2605 3 or less"], ["none","Not rated"] ] },
  { key: "time", label: "Time", get: timeBucket, options: [
    ["quick","30 min or less"], ["hour","30\u201360 min"],
    ["medium","1\u20133 hrs"], ["long","3+ hrs"] ] },

  { key: "protein", label: "Protein", options: [
    ["chicken","Chicken"], ["beef","Beef"], ["pork","Pork"], ["lamb","Lamb"],
    ["seafood","Seafood"], ["meatless","Meatless"] ] },
  { key: "dish", label: "Kind", options: [
    ["soup","Soup & chili"], ["pasta","Pasta"], ["mexican","Mexican"],
    ["casserole","Casserole"], ["sandwich","Sandwiches"], ["salad","Salad"],
    ["asian","Asian"], ["skillet","Other mains"],
    ["breakfast","Breakfast"], ["dessert","Dessert"] ] },
  { key: "method", label: "How", options: [
    ["slow cooker","Slow cooker"], ["oven","Oven"], ["stovetop","Stovetop"],
    ["blackstone","Blackstone"], ["smoker","Smoker"], ["air fryer","Air fryer"],
    ["grill","Grill"], ["no-cook","No-cook"] ] },
];

const rxActive = { rating: new Set(), time: new Set(), protein: new Set(), dish: new Set(), method: new Set() };
let rxFromFreezer = false;   // "From my freezer" filter
let rxOnlyNew     = false;   // "New this week" filter
let rxNewestFirst = false;   // show recipes you've added, newest first
let rxSearch  = "";
let rxStore   = "shopping";
let ratings   = {};   // recipe id -> 1..5, shared by the whole family
let myRecipes = [];   // yours, live from Firebase
let rxEditing = null;

// The PPP library is fixed reference data in code; anything you add
// lives in Firebase. Browsing sees one merged list.
const LIBRARY = family.features.freezerRecipes
  ? RECIPES
  : RECIPES.filter(r => !String(r.box || "").startsWith("freezer"));

function allRecipes() {
  return LIBRARY.concat(myRecipes);
}

// Recipes in the shared pool belong to whichever family added them.
// Only that family edits or deletes them; everyone can cook from them.
function isMine(r) { return recipeOwner(r) === familyId; }
function ownerLabel(r) {
  return isMine(r) ? "ours" : (FAMILIES[recipeOwner(r)]?.shortName || recipeOwner(r));
}

// ── Knowing when a recipe was added ──────────────────────────────
// Firebase push keys start with the creation time (milliseconds, in a
// base-64 alphabet), so the date a recipe was added can be read back
// from its key without storing anything — it works for old recipes too.
const PUSH_CHARS = "-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz";

function pushKeyTime(key) {
  if (!key || key.length < 8) return null;
  let t = 0;
  for (let i = 0; i < 8; i++) {
    const n = PUSH_CHARS.indexOf(key[i]);
    if (n < 0) return null;
    t = t * 64 + n;
  }
  return t;
}

function addedAt(r) { return pushKeyTime(r.fbKey) ?? r.updatedAt ?? null; }

const NEW_DAYS = 7;
function isNewRecipe(r) {
  const t = r.custom && addedAt(r);
  return !!t && Date.now() - t < NEW_DAYS * 864e5;
}

// "Added since you last looked" is tracked per device. The first time a
// device ever loads, it counts as having seen everything so far, rather
// than flagging the whole library as new.
const RX_SEEN_KEY = "fam-rx-seen-v1";
function rxSeen() {
  try { return Number(localStorage.getItem(RX_SEEN_KEY)) || null; } catch { return null; }
}
function markRecipesSeen() {
  try { localStorage.setItem(RX_SEEN_KEY, String(Date.now())); } catch { /* storage blocked: no badge, no harm */ }
}
function unseenRecipeCount() {
  const seen = rxSeen();
  if (!seen) return 0;
  return myRecipes.filter(r => (addedAt(r) || 0) > seen).length;
}

function recipeById(id) {
  return allRecipes().find(r => r.id === id) || null;
}

function rxSearchMatch(r, needle) {
  if (r.name && r.name.toLowerCase().includes(needle)) return true;
  return (r.ingredients || []).some(i => i.toLowerCase().includes(needle));
}

function rxMatches() {
  const needle = rxSearch.trim().toLowerCase();
  const list = allRecipes().filter(r =>
    (!needle || rxSearchMatch(r, needle)) &&
    (!rxFromFreezer || freezerMatches(r).length > 0) &&
    (!rxOnlyNew || isNewRecipe(r)) &&
    RX_FILTERS.every(f => {
      const sel = rxActive[f.key];
      return sel.size === 0 || sel.has(f.get ? f.get(r) : r[f.key]);
    })
  );
  if (!rxNewestFirst) return list;
  // Recipes you've added, newest first; the built-in library has no date, so it follows in its usual order.
  return list
    .map((r, i) => ({ r, i, t: r.custom ? (addedAt(r) || 0) : 0 }))
    .sort((a, b) => b.t - a.t || a.i - b.i)
    .map(x => x.r);
}

function renderRecipes() {
  const wrap = document.getElementById("rx-filters");
  wrap.innerHTML = "";

  // Finding what was added lately: just the new ones, or everything newest first.
  {
    const row = document.createElement("div");
    row.className = "rx-frow";
    const lbl = document.createElement("span");
    lbl.className   = "rx-flabel";
    lbl.textContent = "New";
    row.appendChild(lbl);

    const onlyNew = document.createElement("button");
    const nNew = allRecipes().filter(isNewRecipe).length;
    onlyNew.className   = "rx-chip" + (rxOnlyNew ? " on" : "");
    onlyNew.textContent = `🆕 Added this week (${nNew})`;
    onlyNew.onclick = () => { rxOnlyNew = !rxOnlyNew; renderRecipes(); };
    row.appendChild(onlyNew);

    const newest = document.createElement("button");
    newest.className   = "rx-chip" + (rxNewestFirst ? " on" : "");
    newest.textContent = "↓ Newest first";
    newest.onclick = () => { rxNewestFirst = !rxNewestFirst; renderRecipes(); };
    row.appendChild(newest);
    wrap.appendChild(row);
  }

  // What can I make from the freezer? Only offered on dashboards that have one.
  if (family.features.freezer) {
    const row = document.createElement("div");
    row.className = "rx-frow";
    const lbl = document.createElement("span");
    lbl.className   = "rx-flabel";
    lbl.textContent = "Have";
    row.appendChild(lbl);
    const btn = document.createElement("button");
    const n = allRecipes().filter(r => freezerMatches(r).length > 0).length;
    btn.className   = "rx-chip" + (rxFromFreezer ? " on" : "");
    btn.textContent = `🧊 From my freezer (${n})`;
    btn.onclick = () => { rxFromFreezer = !rxFromFreezer; renderRecipes(); };
    row.appendChild(btn);
    wrap.appendChild(row);
  }

  RX_FILTERS.forEach(f => {
    const row = document.createElement("div");
    row.className = "rx-frow";
    const lbl = document.createElement("span");
    lbl.className   = "rx-flabel";
    lbl.textContent = f.label;
    row.appendChild(lbl);
    f.options.forEach(([val, text]) => {
      const btn = document.createElement("button");
      btn.className   = "rx-chip" + (rxActive[f.key].has(val) ? " on" : "");
      btn.textContent = text;
      btn.onclick = () => {
        const sel = rxActive[f.key];
        if (sel.has(val)) sel.delete(val); else sel.add(val);
        renderRecipes();
      };
      row.appendChild(btn);
    });
    wrap.appendChild(row);
  });

  const list  = rxMatches();
  const total = allRecipes().length;
  const count = document.getElementById("rx-count");
  count.innerHTML = "";
  const txt = document.createElement("span");
  txt.textContent = list.length === total
    ? `${total} recipes`
    : `${list.length} of ${total} recipes`;
  count.appendChild(txt);
  if (list.length !== total) {
    const clear = document.createElement("button");
    clear.className   = "rx-clear";
    clear.textContent = "Clear";
    clear.onclick = () => {
      Object.values(rxActive).forEach(s => s.clear());
      rxFromFreezer = false;
      rxOnlyNew = false;
      rxSearch = "";
      document.getElementById("rx-search").value = "";
      renderRecipes();
    };
    count.appendChild(clear);
  }

  const listEl = document.getElementById("rx-list");
  listEl.innerHTML = "";
  if (!list.length) {
    const nothingNew = rxOnlyNew && !allRecipes().some(isNewRecipe);
    listEl.innerHTML = nothingNew
      ? `<div class="rx-empty">Nothing added in the last ${NEW_DAYS} days.</div>`
      : '<div class="rx-empty">Nothing matches that combination — try clearing a filter.</div>';
    return;
  }
  list.forEach(r => {
    const card = document.createElement("div");
    card.className = "rx-card";
    card.innerHTML =
      '<div class="rx-name"></div>' +
      '<div class="rx-cmeta"></div>' +
      '<div class="rx-tags"></div>';
    card.querySelector(".rx-name").textContent  = r.name;
    const tot = formatMinutes(totalMinutes(r));
    card.querySelector(".rx-cmeta").textContent = [
      r.serves && `Serves ${r.serves}`,
      r.prep && `${r.prep} prep`,
      tot && `${tot} total`,
    ].filter(Boolean).join(" · ");
    const stars = ratingOf(r);
    if (stars) {
      const el = document.createElement("span");
      el.className   = "rx-stars-mini";
      el.textContent = starString(stars);
      card.querySelector(".rx-cmeta").after(el);
    }
    const tags = card.querySelector(".rx-tags");
    if (r.protein !== "none") tags.appendChild(rxTag(r.protein, "p-" + r.protein));
    if (r.method) tags.appendChild(rxTag(r.method));
    if (r.custom)     tags.appendChild(rxTag(ownerLabel(r), "ours"));
    else if (r.week)  tags.appendChild(rxTag("wk " + r.week));
    if (isNewRecipe(r)) tags.prepend(rxTag("new", "new"));
    if (freezerMatches(r).length) tags.appendChild(rxTag("🧊 have it", "have"));
    card.onclick = () => openRecipe(r);
    listEl.appendChild(card);
  });
}

function rxTag(text, cls) {
  const el = document.createElement("span");
  el.className   = "rx-tag" + (cls ? " " + cls : "");
  el.textContent = text;
  return el;
}

// PPP cards separate freezer-prep-day ingredients from serving-day
// ones. Those subheadings render as section labels rather than as
// something you can accidentally add to the list.
const RX_SUBHEADS = ["serving day","sauce","topping","ganache","vanilla glaze","homemade dressing"];

function openRecipe(r) {
  document.getElementById("rx-title").textContent = r.name;

  const meta = document.getElementById("rx-meta");
  meta.innerHTML = "";
  [ r.serves && `Serves ${r.serves}`,
    r.calories && `${r.calories} cal each`,
    r.prep && `${r.prep} prep`,
    r.cook && `${r.cookLabel || "cook"} ${r.cook}`,
    formatMinutes(totalMinutes(r)) && `${formatMinutes(totalMinutes(r))} total`,
    r.method,
    r.week ? `Week ${r.week}` : null,
    r.custom && addedAt(r)
      ? `Added ${new Date(addedAt(r)).toLocaleDateString("en-US", { month: "short", day: "numeric" })}`
        + (isMine(r) ? "" : ` by ${ownerLabel(r)}`)
      : null,
    freezerLine(r),
    r.source || null,
  ].filter(Boolean).forEach(t => {
    const el = document.createElement("span");
    el.textContent = t;
    meta.appendChild(el);
  });

  const editBtn = document.getElementById("rx-edit-wrap");
  if (editBtn) editBtn.remove();
  if (r.custom && isMine(r)) {
    const wrap = document.createElement("div");
    wrap.id = "rx-edit-wrap";
    const b = document.createElement("button");
    b.className   = "rxf-mode";
    b.textContent = "Edit this recipe";
    b.onclick = () => { closeRecipe(); openRecipeForm(r); };
    wrap.appendChild(b);
    meta.after(wrap);
  }

  renderStars(r);
  renderRxStores();

  const ings = document.getElementById("rx-ings");
  ings.innerHTML = "";
  r.ingredients.forEach(line => {
    if (RX_SUBHEADS.includes(line.trim().toLowerCase())) {
      const h = document.createElement("div");
      h.className   = "rx-sub";
      h.textContent = line.trim();
      ings.appendChild(h);
      return;
    }
    const row = document.createElement("div");
    row.className = "rx-ing";
    row.innerHTML = '<span class="rx-plus">+</span><span class="rx-itext"></span>';
    row.querySelector(".rx-itext").textContent = line;
    row.onclick = async () => {
      row.classList.add("added");
      row.querySelector(".rx-plus").textContent = "\u2713";
      await addItem(rxStore, line);
      setTimeout(() => {
        row.classList.remove("added");
        row.querySelector(".rx-plus").textContent = "+";
      }, 1200);
    };
    ings.appendChild(row);
  });

  const steps = document.getElementById("rx-steps");
  steps.innerHTML = "";
  r.steps.forEach(t => {
    const li = document.createElement("li");
    li.textContent = t;
    steps.appendChild(li);
  });

  const days = document.getElementById("rx-days");
  days.innerHTML = "";

  // Optional, and remembered only for this sheet: pick who's cooking
  // first, then tap the night. Leaving it unset just plans the meal.
  let rxCook = null;

  const cookHead = document.createElement("div");
  cookHead.className   = "rx-planhead";
  cookHead.textContent = "Who's cooking (optional)";
  days.appendChild(cookHead);

  const cookRow = document.createElement("div");
  cookRow.className = "ma-cooks";
  const paintCooks = () => {
    cookRow.innerHTML = "";
    // "Eating out" belongs on a night, not on a recipe you just chose.
    COOKS.filter(c => c.id !== "out").forEach(c => {
      const b = document.createElement("button");
      b.className   = "ma-cook" + (rxCook === c.id ? " on" : "");
      b.textContent = c.name;
      if (rxCook === c.id) { b.style.background = c.color; b.style.borderColor = c.color; }
      b.onclick = () => { rxCook = rxCook === c.id ? null : c.id; paintCooks(); };
      cookRow.appendChild(b);
    });
  };
  paintCooks();
  days.appendChild(cookRow);

  [0, 1].forEach(offset => {
    const head = document.createElement("div");
    head.className   = "rx-planhead";
    head.textContent = WEEK_LABELS[offset] + " — dinner";
    days.appendChild(head);

    const row = document.createElement("div");
    row.className = "rx-dayrow";
    weekDates(offset).forEach(dateStr => {
      const d   = new Date(dateStr + "T00:00:00");
      const btn = document.createElement("button");
      btn.className   = "rx-day" + (isToday(d) ? " today" : "");
      btn.textContent = d.toLocaleDateString("en-US", { weekday: "short" });
      btn.onclick = async () => {
        await planMeal("weekly", dateStr, "dinner", r.name, r.id);
        await setCook("weekly", dateStr, "dinner", rxCook);
        closeRecipe();
        const who = cookById(rxCook);
        showToast(who ? `${who.name} cooking ${displayDate(d)}` : `Planned for ${displayDate(d)}`);
      };
      row.appendChild(btn);
    });
    days.appendChild(row);
  });

  // Trip mode adds breakfast and lunch, so planning there needs to
  // know which slot as well as which day.
  const trip = tripDates();
  if (trip.length) {
    let rxSlot = "dinner";

    const tripHead = document.createElement("div");
    tripHead.className   = "rx-planhead";
    tripHead.textContent = "Trip";
    days.appendChild(tripHead);

    const slotRow = document.createElement("div");
    slotRow.className = "ma-slots";
    const tripRow = document.createElement("div");
    tripRow.className = "rx-dayrow";

    const paintSlots = () => {
      slotRow.innerHTML = "";
      [["breakfast","Breakfast"],["lunch","Lunch"],["dinner","Dinner"]].forEach(([id, label]) => {
        const b = document.createElement("button");
        b.className   = "ma-slot" + (rxSlot === id ? " on" : "");
        b.textContent = label;
        b.onclick = () => { rxSlot = id; paintSlots(); };
        slotRow.appendChild(b);
      });
    };
    paintSlots();

    trip.forEach(ds => {
      const d   = new Date(ds + "T00:00:00");
      const btn = document.createElement("button");
      btn.className   = "rx-day" + (isToday(d) ? " today" : "");
      btn.textContent = d.toLocaleDateString("en-US", { month: "numeric", day: "numeric" });
      btn.onclick = async () => {
        await planMeal("trip", ds, rxSlot, r.name, r.id);
        await setCook("trip", ds, rxSlot, rxCook);
        closeRecipe();
        const who = cookById(rxCook);
        showToast(who ? `${who.name} cooking ${displayDate(d)}` : `Planned for ${displayDate(d)}`);
      };
      tripRow.appendChild(btn);
    });

    days.appendChild(slotRow);
    days.appendChild(tripRow);
  }

  document.getElementById("rx-overlay").classList.remove("hidden");
}

function renderStars(r) {
  const wrap = document.getElementById("rx-stars");
  wrap.innerHTML = "";
  const current = ratingOf(r);
  for (let i = 1; i <= 5; i++) {
    const b = document.createElement("button");
    b.className   = "rx-star" + (i <= current ? " on" : "");
    b.textContent = i <= current ? "\u2605" : "\u2606";
    b.setAttribute("aria-label", `${i} star${i === 1 ? "" : "s"}`);
    b.onclick = async () => {
      await setRating(r.id, current === i ? 0 : i);
      renderStars(r);
    };
    wrap.appendChild(b);
  }
}

function renderRxStores() {
  const wrap = document.getElementById("rx-stores");
  wrap.innerHTML = "";
  STORES.forEach(st => {
    const btn = document.createElement("button");
    btn.className   = "rx-store" + (st.id === rxStore ? " on" : "");
    btn.textContent = `${st.emoji} ${st.name}`;
    if (st.id === rxStore) { btn.style.background = st.color; btn.style.borderColor = st.color; }
    btn.onclick = () => { rxStore = st.id; renderRxStores(); };
    wrap.appendChild(btn);
  });
}

function closeRecipe() { document.getElementById("rx-overlay").classList.add("hidden"); }
document.getElementById("rx-close").onclick = closeRecipe;
document.getElementById("rx-overlay").addEventListener("click", e => {
  if (e.target === document.getElementById("rx-overlay")) closeRecipe();
});


// ── Add / edit your own recipes ──────────────────────────────────
const RXF_PICKS = {
  protein: ["chicken","beef","pork","lamb","seafood","meatless","none"],
  dish:    ["soup","pasta","mexican","casserole","sandwich","salad","asian","skillet","breakfast","dessert"],
  method:  ["slow cooker","oven","stovetop","blackstone","smoker","air fryer","grill","no-cook"],
};
const RXF_LABELS = {
  none: "None", skillet: "Other main", soup: "Soup & chili",
  "air fryer": "Air fryer", "slow cooker": "Slow cooker", "no-cook": "No-cook",
  mexican: "Mexican", asian: "Asian", sandwich: "Sandwich",
};
let rxfPicked = { protein: "chicken", dish: "skillet", method: "oven" };

function rxfLabel(v) {
  return RXF_LABELS[v] || v.charAt(0).toUpperCase() + v.slice(1);
}

function renderRxfPicks() {
  Object.keys(RXF_PICKS).forEach(key => {
    const wrap = document.getElementById("rxf-" + key);
    wrap.innerHTML = "";
    RXF_PICKS[key].forEach(v => {
      const b = document.createElement("button");
      b.className   = "rxf-pick" + (rxfPicked[key] === v ? " on" : "");
      b.textContent = rxfLabel(v);
      b.onclick = () => { rxfPicked[key] = v; renderRxfPicks(); };
      wrap.appendChild(b);
    });
  });
}

// Guess tags from the text so a pasted recipe lands in the right
// filters without anyone having to think about it. Always editable.
function rxfGuess(text) {
  const t = text.toLowerCase();
  const has = re => new RegExp(re).test(t);
  let protein = "meatless";
  if (has("shrimp|salmon|tilapia|crab|tuna|\\bfish\\b|scallop")) protein = "seafood";
  else if (has("\\bchicken\\b|rotisserie|turkey"))               protein = "chicken";
  else if (has("ground beef|chuck roast|brisket|steak|\\bbeef\\b")) protein = "beef";
  else if (has("\\blamb\\b|mutton"))                            protein = "lamb";
  else if (has("\\bpork\\b|bacon|sausage|\\bham\\b"))          protein = "pork";

  let dish = "skillet";
  if (has("soup|chili|stew|gumbo|chowder"))                    dish = "soup";
  else if (has("salad"))                                       dish = "salad";
  else if (has("taco|enchilada|burrito|quesadilla|fajita"))     dish = "mexican";
  else if (has("pasta|lasagna|spaghetti|macaroni|alfredo|ziti")) dish = "pasta";
  else if (has("sandwich|wrap|slider|burger|melt"))            dish = "sandwich";
  else if (has("casserole|\\bbake\\b|pot pie"))                dish = "casserole";
  else if (has("stir.fry|teriyaki|sesame|\\bthai\\b"))         dish = "asian";
  else if (has("\\bpie\\b|cake|cookie|brownie|dessert|ice cream")) dish = "dessert";
  else if (has("pancake|waffle|french toast|egg bites|\\bgrits\\b")) dish = "breakfast";

  let method = "stovetop";
  if (has("air.?fry"))                                        method = "air fryer";
  else if (has("blackstone|flat.?top|\\bgriddle\\b"))          method = "blackstone";
  else if (has("smoker|smoke it|pellet grill|pit boss|traeger|wood chips")) method = "smoker";
  else if (has("slow cooker|crockpot|crock pot"))             method = "slow cooker";
  else if (has("\\bgrill\\b|charcoal|over direct heat"))       method = "grill";
  else if (has("preheat oven|\\bbake\\b|oven to"))             method = "oven";
  return { protein, dish, method };
}

// Split a pasted block into a name, ingredients and steps. Uses
// section headings when they exist and falls back to shape: lines
// that start with a quantity are ingredients, prose is a step.
function rxfSplit(raw) {
  const lines = raw.split("\n").map(l => l.trim()).filter(Boolean);
  if (!lines.length) return null;

  const ING_HEAD  = /^(ingredients?|you.?ll need|what you need)\b/i;
  const STEP_HEAD = /^(directions?|instructions?|method|steps|preparation|how to)\b/i;
  // Metadata lines sit above the ingredients on most cards and pages.
  // Pull the useful numbers out of them instead of mistaking them for
  // a step, which is what happens if you just let them fall through.
  const META = /^(serves|servings|yield|makes|prep|cook|bake|total|calories|difficulty|course|cuisine|author|category|keyword|nutrition|rated?)\b\s*:?/i;
  // Recipe sites wrap the actual recipe in ratings, share prompts and
  // navigation. None of it starts with a quantity or reads like a
  // step, but it does slip through, so drop the usual offenders.
  const JUNK = /^(\d+(\.\d+)?\s*(from|out of|\/)\s*\d|\u2605|\u2606|rate this|print recipe|jump to|save recipe|pin recipe|share|advertisement|shop this|\d+\s*(reviews?|votes?|ratings?|comments?)\b)/i;
  const QTY = /^([\u2022\u00b7\-*]\s*)?(\d|\u00bc|\u00bd|\u00be|\u2153|\u2154|\u215b|a |an |one |two |three |half |pinch|dash|salt|pepper)/i;

  // Recipe sites bury the recipe under an intro paragraph. When the
  // paste has real Ingredients/Directions headings, trust them and
  // drop anything above — otherwise fall back to guessing by shape.
  const hasHeads = lines.some(l => ING_HEAD.test(l) || STEP_HEAD.test(l));

  let name = "", mode = "", ings = [], steps = [], metaLines = [];
  lines.forEach((line, i) => {
    if (ING_HEAD.test(line))  { mode = "ing";  return; }
    if (STEP_HEAD.test(line)) { mode = "step"; return; }
    if (!mode && META.test(line)) { metaLines.push(line); return; }
    if (JUNK.test(line)) return;
    if (!name && i < 3 && !QTY.test(line) && line.length < 80) { name = line; return; }

    const clean = line
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")          // markdown links
      .replace(/^[\s*\u2022\u00b7\-\u25a2\u2610\u2611\u25fb\u25ab]+/, "")
      .replace(/^\d{1,2}[.)]\s*/, "")
      .trim();
    if (!clean) return;
    if (mode === "ing")       ings.push(clean);
    else if (mode === "step") steps.push(clean);
    else if (hasHeads)        return;
    else if (/^\d{1,2}[.)]\s/.test(line) || (line.length > 90 && !QTY.test(line))) steps.push(clean);
    else if (QTY.test(line) && line.length < 90) ings.push(clean);
    else steps.push(clean);
  });

  const meta = metaLines.join(" | ") + " | " + raw;

  // Sites run the number straight into the unit ("Prep Time10minutes
  // mins") and wrap servings in a link, so anchor on the digits and
  // rebuild the wording rather than lifting the text as-is.
  const plural = (n, word) => `${n} ${word}${Number(n) === 1 ? "" : "s"}`;

  const grabTime = key => {
    const re = new RegExp(
      key + "(?:\\s*time)?\\D{0,3}(\\d+)\\s*(hours?|hrs?|minutes?|mins?)" +
      "(?:\\D{0,4}(\\d+)\\s*(?:minutes?|mins?))?", "i");
    const m = meta.match(re);
    if (!m) return "";
    const isHour = /^h/i.test(m[2]);
    let out = plural(m[1], isHour ? "hour" : "minute");
    if (isHour && m[3]) out += " " + plural(m[3], "minute");
    return out;
  };

  const servesM = meta.match(/(?:serves|servings|makes|yield)\D{0,4}(\d+(?:\s*[-\u2013]\s*\d+)?)/i);

  return {
    name:   name || "Untitled recipe",
    ings, steps,
    serves: servesM ? servesM[1].trim() : "",
    prep:   grabTime("prep"),
    cook:   grabTime("cook") || grabTime("bake"),
  };
}

function rxfSetMode(mode) {
  ["link", "photo", "paste", "form"].forEach(m => {
    document.getElementById("rxf-mode-" + m).classList.toggle("on", mode === m);
    document.getElementById(`rxf-${m}-pane`).classList.toggle("hidden", mode !== m);
  });
}

function openRecipeForm(existing) {
  rxEditing = existing || null;
  document.getElementById("rxf-title").textContent = existing ? "Edit recipe" : "Add a recipe";
  document.getElementById("rxf-delete").classList.toggle("hidden", !existing);
  document.getElementById("rxf-paste").value = "";
  document.getElementById("rxf-url").value   = "";
  document.getElementById("rxf-photos").value = "";
  document.getElementById("rxf-photo-count").textContent = "";

  const g = id => document.getElementById(id);
  g("rxf-name").value   = existing ? existing.name   : "";
  g("rxf-serves").value = existing ? existing.serves : "";
  g("rxf-prep").value   = existing ? existing.prep   : "";
  g("rxf-cook").value   = existing ? existing.cook   : "";
  g("rxf-source").value = existing ? (existing.source || "") : "";
  g("rxf-ings").value   = existing ? existing.ingredients.join("\n") : "";
  g("rxf-steps").value  = existing ? existing.steps.join("\n") : "";
  rxfPicked = existing
    ? { protein: existing.protein, dish: existing.dish, method: existing.method }
    : { protein: "chicken", dish: "skillet", method: "oven" };

  renderRxfPicks();
  rxfSetMode(existing ? "form" : "link");
  document.getElementById("rxf-overlay").classList.remove("hidden");
}

function closeRecipeForm() {
  document.getElementById("rxf-overlay").classList.add("hidden");
  rxEditing = null;
}

document.getElementById("rx-add-btn").onclick   = () => openRecipeForm(null);
document.getElementById("rx-search").oninput    = e => { rxSearch = e.target.value; renderRecipes(); };
document.getElementById("rxf-close").onclick    = closeRecipeForm;
document.getElementById("rxf-mode-link").onclick  = () => rxfSetMode("link");
document.getElementById("rxf-mode-photo").onclick = () => rxfSetMode("photo");
document.getElementById("rxf-mode-paste").onclick = () => rxfSetMode("paste");
document.getElementById("rxf-mode-form").onclick  = () => rxfSetMode("form");
document.getElementById("rxf-overlay").addEventListener("click", e => {
  if (e.target === document.getElementById("rxf-overlay")) closeRecipeForm();
});

document.getElementById("rxf-parse").onclick = () => {
  const raw = document.getElementById("rxf-paste").value;
  let out;
  try {
    out = rxfSplit(raw);
  } catch (err) {
    console.error("recipe parse failed", err);
    showToast("Couldn't read that — switch to Type it out");
    rxfSetMode("form");
    return;
  }
  if (!out || (!out.ings.length && !out.steps.length)) {
    showToast("Nothing recognisable — try Type it out");
    rxfSetMode("form");
    return;
  }
  document.getElementById("rxf-name").value   = out.name;
  document.getElementById("rxf-serves").value = out.serves;
  if (out.prep) document.getElementById("rxf-prep").value = out.prep;
  if (out.cook) document.getElementById("rxf-cook").value = out.cook;
  document.getElementById("rxf-ings").value   = out.ings.join("\n");
  document.getElementById("rxf-steps").value  = out.steps.join("\n");
  rxfPicked = rxfGuess(raw);
  renderRxfPicks();
  rxfSetMode("form");
  showToast(`Found ${out.ings.length} ingredients, ${out.steps.length} steps`);
};

// Both importers (web link, photo) hand back the same shape and land in
// the same review form as a pasted recipe, so nothing is saved until
// it's been looked over.
function rxfFillFromImport(data) {
  const g = id => document.getElementById(id);
  g("rxf-name").value   = data.name;
  g("rxf-serves").value = data.serves;
  g("rxf-prep").value   = data.prep;
  g("rxf-cook").value   = data.cook;
  g("rxf-source").value = data.source || "";
  g("rxf-ings").value   = data.ingredients.join("\n");
  g("rxf-steps").value  = data.steps.join("\n");
  rxfPicked = rxfGuess([data.name, ...data.ingredients, ...data.steps].join("\n"));
  renderRxfPicks();
  rxfSetMode("form");
  showToast(`Found ${data.ingredients.length} ingredients, ${data.steps.length} steps`);
}

// Run an import request with the button showing progress. `request`
// returns a fetch Response; failures surface the server's own message.
async function rxfRunImport(btn, busyLabel, idleLabel, failMsg, request) {
  btn.disabled    = true;
  btn.textContent = busyLabel;
  try {
    const res  = await request();
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { showToast(data.error || failMsg); return; }
    rxfFillFromImport(data);
  } catch {
    showToast(failMsg);
  } finally {
    btn.disabled    = false;
    btn.textContent = idleLabel;
  }
}

// Import from a web address (api/recipe.js reads the page's embedded
// recipe data).
function rxfImportUrl() {
  const url = document.getElementById("rxf-url").value.trim();
  if (!url) { showToast("Paste a recipe link first"); return; }
  return rxfRunImport(
    document.getElementById("rxf-fetch"),
    "Importing…", "Import recipe →", "Couldn't import that link",
    () => fetch("/api/recipe?url=" + encodeURIComponent(url)));
}
document.getElementById("rxf-fetch").onclick = rxfImportUrl;
document.getElementById("rxf-url").addEventListener("keydown", e => { if (e.key === "Enter") rxfImportUrl(); });

// Phone photos run to several MB each, past what the server accepts, and
// far more detail than reading text needs. Shrink to a JPEG in the browser
// before sending.
const RXF_MAX_PHOTOS = 4;
const RXF_MAX_SIDE   = 1600;

async function rxfShrinkPhoto(file) {
  const bitmap = await createImageBitmap(file);
  const scale  = Math.min(1, RXF_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width  = Math.round(bitmap.width  * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
  return { mediaType: "image/jpeg", data: dataUrl.slice(dataUrl.indexOf(",") + 1) };
}

document.getElementById("rxf-photos").addEventListener("change", e => {
  const n = e.target.files.length;
  document.getElementById("rxf-photo-count").textContent =
    !n ? "" : n > RXF_MAX_PHOTOS ? `Pick up to ${RXF_MAX_PHOTOS} photos` : `${n} photo${n === 1 ? "" : "s"} selected`;
});

document.getElementById("rxf-read-photo").onclick = () => {
  const files = [...document.getElementById("rxf-photos").files];
  if (!files.length) { showToast("Pick a photo first"); return; }
  if (files.length > RXF_MAX_PHOTOS) { showToast(`Pick up to ${RXF_MAX_PHOTOS} photos`); return; }
  return rxfRunImport(
    document.getElementById("rxf-read-photo"),
    "Reading…", "Read recipe →", "Couldn't read that photo",
    async () => fetch("/api/recipe-image", {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ images: await Promise.all(files.map(rxfShrinkPhoto)) }),
    }));
};

document.getElementById("rxf-save").onclick = async () => {
  const g   = id => document.getElementById(id).value.trim();
  const name = g("rxf-name");
  if (!name) { showToast("Give it a name"); return; }
  const lines = id => document.getElementById(id).value
    .split("\n").map(l => l.trim()).filter(Boolean);

  const entry = {
    name,
    serves: g("rxf-serves"), prep: g("rxf-prep"),
    cook: g("rxf-cook"), cookLabel: "cook",
    protein: rxfPicked.protein, dish: rxfPicked.dish, method: rxfPicked.method,
    category: rxfPicked.dish === "dessert" ? "dessert"
            : rxfPicked.dish === "breakfast" ? "breakfast" : "main",
    ingredients: lines("rxf-ings"), steps: lines("rxf-steps"),
    source: g("rxf-source"), updatedAt: Date.now(),
    addedBy: rxEditing ? recipeOwner(rxEditing) : familyId,
  };

  if (rxEditing) await set(ref(recipesDb, `customRecipes/${rxEditing.fbKey}`), entry);
  else           await push(ref(recipesDb, "customRecipes"), entry);

  closeRecipeForm();
  showToast(rxEditing ? "Recipe updated" : "Recipe saved");
};

document.getElementById("rxf-delete").onclick = async () => {
  if (!rxEditing) return;
  if (!confirm(`Delete "${rxEditing.name}"? This can't be undone.`)) return;
  await remove(ref(recipesDb, `customRecipes/${rxEditing.fbKey}`));
  closeRecipeForm();
  showToast("Recipe deleted");
};

onValue(ref(db, "recipeRatings"), snap => {
  ratings = snap.val() || {};
  if (activeStore === "recipes") renderRecipes();
});

onValue(ref(recipesDb, "customRecipes"), snap => {
  const val = snap.val() || {};
  myRecipes = Object.entries(val).map(([key, v]) => ({
    ...v, fbKey: key, id: "my-" + key, custom: true, week: null, box: "ours",
    ingredients: v.ingredients || [], steps: v.steps || [],
  }));
  if (rxSeen() === null || activeStore === "recipes") markRecipesSeen();
  if (activeStore === "recipes") renderRecipes();
  if (activeStore === "meals") renderIdeas();       // an idea just saved as a recipe becomes a link
  renderTabs();
});


// Whoever is making dinner that night. Colours match the calendars so
// a glance at the wall reads the same way as the schedule does.
const COOKS = [
  ...family.members.map(({ id, name, color }) => ({ id, name, color })),
  { id: "out", name: "Eating out", color: "#5F5E5A" },
];

function cookById(id) { return COOKS.find(c => c.id === id) || null; }

// ── Meal slots: shared helpers ───────────────────────────────────
// Weekly plans only have dinner; trip plans have all three. Both
// store an optional "<meal>Recipe" key alongside the text so a night
// can point back at the recipe it came from.
function mealBase(planType, dateStr) {
  return planType === "weekly"
    ? `mealplan/weekly/${dateStr}`
    : `mealplan/trip/days/${dateStr}`;
}

function mealDay(planType, dateStr) {
  return planType === "weekly"
    ? (mealPlanData.weekly || {})[dateStr] || {}
    : ((mealPlanData.trip || {}).days || {})[dateStr] || {};
}

// Planning is rarely just for today — a week of buttons was too
// narrow, so every day picker offers this week and next.
function weekDates(offset) {
  const start = getMonday(new Date());
  start.setDate(start.getDate() + offset * 7);
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(start);
    d.setDate(d.getDate() + i);
    return localDateStr(d);
  });
}

const WEEK_LABELS = ["This week", "Next week"];

function tripDates() {
  const cfg = (mealPlanData.trip || {}).config || {};
  if (!cfg.active || !cfg.startDate || !cfg.endDate) return [];
  const out = [], end = new Date(cfg.endDate + "T00:00:00");
  for (let d = new Date(cfg.startDate + "T00:00:00"); d <= end; d.setDate(d.getDate() + 1)) {
    out.push(localDateStr(d));
  }
  return out;
}

async function planMeal(planType, dateStr, meal, name, recipeId) {
  const base = mealBase(planType, dateStr);
  await set(ref(db, `${base}/${meal}`), name);
  if (recipeId) await set(ref(db, `${base}/${meal}Recipe`), recipeId);
  else          await remove(ref(db, `${base}/${meal}Recipe`));
}

async function clearMeal(planType, dateStr, meal) {
  const base = mealBase(planType, dateStr);
  await remove(ref(db, `${base}/${meal}`));
  await remove(ref(db, `${base}/${meal}Recipe`));
  await remove(ref(db, `${base}/${meal}Cook`));
}

async function setCook(planType, dateStr, meal, cookId) {
  const path = `${mealBase(planType, dateStr)}/${meal}Cook`;
  if (cookId) await set(ref(db, path), cookId);
  else        await remove(ref(db, path));
}

async function moveMeal(planType, fromDate, fromMeal, toDate, toMeal) {
  const day = mealDay(planType, fromDate);
  const val = day[fromMeal];
  if (!val) return;
  await planMeal(planType, toDate, toMeal, val, day[fromMeal + "Recipe"]);
  await setCook(planType, toDate, toMeal, day[fromMeal + "Cook"]);
  if (!(fromDate === toDate && fromMeal === toMeal)) {
    await clearMeal(planType, fromDate, fromMeal);
  }
}

// ── Meal actions sheet ───────────────────────────────────────────
let maCtx = null;

function openMealActions(planType, dateStr, meal) {
  const day = mealDay(planType, dateStr);
  const val = day[meal];
  if (!val) return;
  maCtx = { planType, dateStr, meal, slot: meal };

  document.getElementById("ma-title").textContent =
    displayDate(new Date(dateStr + "T00:00:00"));
  document.getElementById("ma-meal").textContent = val;

  const linkId  = day[meal + "Recipe"];
  const openBtn = document.getElementById("ma-open");
  openBtn.classList.toggle("hidden", !linkId);
  openBtn.onclick = () => {
    const r = recipeById(linkId);
    closeMealActions();
    if (r) openRecipe(r);
    else showToast("That recipe is no longer in the library");
  };

  const isTrip = planType === "trip";
  document.getElementById("ma-slot-h").classList.toggle("hidden", !isTrip);
  const slotsEl = document.getElementById("ma-slots");
  slotsEl.classList.toggle("hidden", !isTrip);
  slotsEl.innerHTML = "";
  if (isTrip) {
    [["breakfast","Breakfast"],["lunch","Lunch"],["dinner","Dinner"]].forEach(([id, label]) => {
      const b = document.createElement("button");
      b.className   = "ma-slot" + (maCtx.slot === id ? " on" : "");
      b.textContent = label;
      b.onclick = () => { maCtx.slot = id; openMealActionsDays(); renderMaSlots(); };
      slotsEl.appendChild(b);
    });
  }

  renderCookPicks();
  openMealActionsDays();
  document.getElementById("ma-clear").onclick = async () => {
    await clearMeal(planType, dateStr, meal);
    closeMealActions();
    showToast("Cleared");
  };
  document.getElementById("ma-overlay").classList.remove("hidden");
}

function renderCookPicks() {
  const wrap = document.getElementById("ma-cooks");
  wrap.innerHTML = "";
  const current = mealDay(maCtx.planType, maCtx.dateStr)[maCtx.meal + "Cook"];
  COOKS.forEach(c => {
    const b = document.createElement("button");
    b.className   = "ma-cook" + (current === c.id ? " on" : "");
    b.textContent = c.name;
    if (current === c.id) { b.style.background = c.color; b.style.borderColor = c.color; }
    b.onclick = async () => {
      // Tapping the person already chosen clears it, so a night can go
      // back to nobody in particular.
      await setCook(maCtx.planType, maCtx.dateStr, maCtx.meal,
                    current === c.id ? null : c.id);
      renderCookPicks();
    };
    wrap.appendChild(b);
  });
}

function renderMaSlots() {
  document.querySelectorAll("#ma-slots .ma-slot").forEach((b, i) => {
    b.classList.toggle("on", ["breakfast","lunch","dinner"][i] === maCtx.slot);
  });
}

function openMealActionsDays() {
  const wrap = document.getElementById("ma-days");
  wrap.innerHTML = "";

  const groups = maCtx.planType === "weekly"
    ? [[WEEK_LABELS[0], weekDates(0)], [WEEK_LABELS[1], weekDates(1)]]
    : [["Trip", tripDates()]];

  groups.forEach(([label, dates]) => {
    if (!dates.length) return;
    if (groups.length > 1) {
      const head = document.createElement("div");
      head.className   = "rx-planhead";
      head.textContent = label;
      wrap.appendChild(head);
    }
    const row = document.createElement("div");
    row.className = "ma-dayrow";
    dates.forEach(ds => {
      const d    = new Date(ds + "T00:00:00");
      const same = ds === maCtx.dateStr && maCtx.slot === maCtx.meal;
      const btn  = document.createElement("button");
      btn.className = "ma-day" + (isToday(d) ? " today" : "") + (same ? " current" : "");
      btn.textContent = maCtx.planType === "weekly"
        ? d.toLocaleDateString("en-US", { weekday: "short" })
        : d.toLocaleDateString("en-US", { month: "numeric", day: "numeric" });
      btn.onclick = async () => {
        if (same) return;
        await moveMeal(maCtx.planType, maCtx.dateStr, maCtx.meal, ds, maCtx.slot);
        closeMealActions();
        showToast(`Moved to ${displayDate(d)}`);
      };
      row.appendChild(btn);
    });
    wrap.appendChild(row);
  });
}

function closeMealActions() {
  document.getElementById("ma-overlay").classList.add("hidden");
  maCtx = null;
}
document.getElementById("ma-close").onclick = closeMealActions;
document.getElementById("ma-overlay").addEventListener("click", e => {
  if (e.target === document.getElementById("ma-overlay")) closeMealActions();
});

// ── Render: vacations (self-service, multiple trips via sub-tabs) ─
function renderVacations() {
  const subTabsEl  = document.getElementById("vacation-subtabs");
  const frameWrap  = document.getElementById("vacation-frame-wrap");
  const emptyEl    = document.getElementById("vacation-empty");
  const removeBtn  = document.getElementById("vacation-remove-btn");
  subTabsEl.innerHTML = "";

  if (VACATIONS.length === 0) {
    frameWrap.classList.add("hidden");
    emptyEl.classList.remove("hidden");
    removeBtn.classList.add("hidden");
    subTabsEl.classList.add("hidden");
    return;
  }

  frameWrap.classList.remove("hidden");
  emptyEl.classList.add("hidden");
  removeBtn.classList.remove("hidden");

  if (VACATIONS.length > 1) {
    subTabsEl.classList.remove("hidden");
    VACATIONS.forEach(v => {
      const isActive = v.id === activeVacationId;
      const btn = document.createElement("button");
      btn.className = "store-tab" + (isActive ? " active" : "");
      btn.style.color        = isActive ? v.color : "#777";
      btn.style.borderBottom = isActive ? `3px solid ${v.color}` : "3px solid transparent";
      btn.style.background   = isActive ? lightenColor(v.color) : "transparent";
      btn.innerHTML = `<span>${v.emoji || "🧳"}</span><span>${v.name}</span>`;
      btn.onclick = () => { activeVacationId = v.id; renderVacations(); };
      subTabsEl.appendChild(btn);
    });
  } else {
    subTabsEl.classList.add("hidden");
  }

  const vacation = VACATIONS.find(v => v.id === activeVacationId) || VACATIONS[0];
  activeVacationId = vacation.id;

  if (currentIframeVacationId !== vacation.id) {
    const iframe = document.getElementById("vacation-iframe");
    // Blob URL instead of srcdoc: srcdoc gives the iframe an opaque/null
    // origin in some browsers, which can silently block cross-origin
    // fetch() calls made inside it (e.g. the live weather widget).
    // A blob: URL gets a normal origin, so fetches work reliably.
    if (iframe.dataset.blobUrl) URL.revokeObjectURL(iframe.dataset.blobUrl);
    const blob = new Blob([vacation.html], { type: "text/html;charset=utf-8" });
    const url  = URL.createObjectURL(blob);
    iframe.src = url;
    iframe.dataset.blobUrl = url;
    currentIframeVacationId = vacation.id;

    // Auto-size the iframe to its actual content height, rather than a
    // fixed viewport height with its own internal scrollbar. Without
    // this, scrolling means fighting two nested scroll areas (the page,
    // then the iframe) — especially awkward on mobile. Since the blob:
    // URL is same-origin, we can read the content's real height and
    // keep it in sync as filters/tabs change how much is visible.
    iframe.onload = () => {
      try {
        const doc = iframe.contentDocument;
        const resizeToContent = () => {
          const h = doc.documentElement.scrollHeight;
          if (h > 0) iframe.style.height = h + "px";
        };
        resizeToContent();
        const ro = new ResizeObserver(resizeToContent);
        ro.observe(doc.body);
      } catch (e) { /* same-origin access failed — falls back to CSS min-height */ }
    };
  }
}

// ── Vacations: add / remove ────────────────────────────────────────
document.getElementById("vacation-add-btn").onclick = openVacationModal;
let vacationFileContent = null;

function openVacationModal() {
  document.getElementById("vacation-modal-name").value = "";
  document.getElementById("vacation-modal-emoji").value = "";
  document.getElementById("vacation-modal-color").value = "#1F5C73";
  document.getElementById("vacation-modal-file").value = "";
  document.getElementById("vacation-modal-filename").textContent = "";
  vacationFileContent = null;
  document.getElementById("vacation-modal-overlay").classList.remove("hidden");
}
function closeVacationModal() {
  document.getElementById("vacation-modal-overlay").classList.add("hidden");
}
document.getElementById("vacation-modal-cancel").onclick = closeVacationModal;
document.getElementById("vacation-modal-overlay").addEventListener("click", e => {
  if (e.target === document.getElementById("vacation-modal-overlay")) closeVacationModal();
});
document.getElementById("vacation-modal-file").addEventListener("change", e => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = ev => {
    vacationFileContent = ev.target.result;
    document.getElementById("vacation-modal-filename").textContent = `✓ ${file.name} loaded`;
  };
  reader.onerror = () => showToast("Couldn't read that file — try again");
  reader.readAsText(file, "UTF-8");
});
document.getElementById("vacation-modal-add").onclick = async () => {
  const name  = document.getElementById("vacation-modal-name").value.trim();
  const emoji = document.getElementById("vacation-modal-emoji").value.trim() || "🧳";
  const color = document.getElementById("vacation-modal-color").value || "#1F5C73";
  if (!name)              { showToast("Enter a trip name"); return; }
  if (!vacationFileContent) { showToast("Choose an HTML dashboard file first"); return; }
  await push(ref(db, "vacations"), { name, emoji, color, html: vacationFileContent, createdAt: Date.now() });
  showToast(`"${name}" added! 🧳`);
  closeVacationModal();
};

document.getElementById("vacation-remove-btn").onclick = () => {
  const vacation = VACATIONS.find(v => v.id === activeVacationId);
  if (!vacation) return;
  document.getElementById("vacation-confirm-text").textContent =
    `Are you sure you want to remove "${vacation.name}"? This can't be undone.`;
  document.getElementById("vacation-confirm-overlay").classList.remove("hidden");
};
document.getElementById("vacation-confirm-cancel").onclick = () => {
  document.getElementById("vacation-confirm-overlay").classList.add("hidden");
};
document.getElementById("vacation-confirm-overlay").addEventListener("click", e => {
  if (e.target === document.getElementById("vacation-confirm-overlay")) {
    document.getElementById("vacation-confirm-overlay").classList.add("hidden");
  }
});
document.getElementById("vacation-confirm-remove").onclick = async () => {
  const vacation = VACATIONS.find(v => v.id === activeVacationId);
  document.getElementById("vacation-confirm-overlay").classList.add("hidden");
  if (!vacation) return;
  await remove(ref(db, `vacations/${vacation.id}`));
  currentIframeVacationId = null;
  showToast(`Removed "${vacation.name}"`);
};

// ── Check-off ────────────────────────────────────────────────────
async function toggleCheck(sourceId, key, currentlyChecked) {
  await update(ref(db, `lists/${sourceId}/${key}`), { checked: !currentlyChecked });
}

// ── Grocery: add / remove ─────────────────────────────────────────
// Quantity is only stored when it's more than one, so items without one look
// exactly as they always have. Returns true when something was added.
async function addItem(storeId, text, qty = 1) {
  const t = text.trim(); if (!t) return false;
  if (getItems(storeId).some(i => i.text.toLowerCase() === t.toLowerCase())) {
    showToast(`"${t}" is already on the list`); return false;
  }
  await push(ref(db, `lists/${storeId}`), qty > 1 ? { text: t, qty } : { text: t });
  showToast(`Added "${t}"${qty > 1 ? ` ×${qty}` : ""} to ${STORES.find(s => s.id === storeId)?.name}`);
  return true;
}

// The quantity picker beside the add box applies to the next thing you add, by
// typing or by tapping a favorite, then goes back to 1.
const QTY_MAX = 99;
let addQty = 1;

function renderAddQty() {
  document.getElementById("add-qty").textContent = addQty;
  document.getElementById("add-qty-minus").disabled = addQty <= 1;
  document.getElementById("add-qty-plus").disabled  = addQty >= QTY_MAX;
}

async function addFromBar(text) {
  if (await addItem(activeStore, text, addQty)) { addQty = 1; renderAddQty(); }
}

document.getElementById("add-qty-minus").onclick = () => { addQty = Math.max(1, addQty - 1); renderAddQty(); };
document.getElementById("add-qty-plus").onclick  = () => { addQty = Math.min(QTY_MAX, addQty + 1); renderAddQty(); };
renderAddQty();

async function removeItem(storeId, key, sourceId) {
  const actualSource = sourceId || storeId;
  const item = lists[actualSource]?.[key];
  await remove(ref(db, `lists/${actualSource}/${key}`));
  if (item) showToast(`Removed "${item.text}"`);
}

// ── Freezer inventory ────────────────────────────────────────────
// What's in the freezer, grouped by category, with a quantity that gets
// nudged up when you stock and down when you cook. Stored per family at
// freezer/{id} = { name, category, qty, note }. Each category records the
// recipe "protein" it matches, which is how recipes will be tied in.
const FREEZER_CATEGORIES = [
  { id: "chicken",  name: "Chicken",         emoji: "🍗", protein: "chicken" },
  { id: "beef",     name: "Beef",            emoji: "🥩", protein: "beef" },
  { id: "pork",     name: "Pork",            emoji: "🥓", protein: "pork" },
  { id: "lamb",     name: "Lamb",            emoji: "🍖", protein: "lamb" },
  { id: "seafood",  name: "Seafood",         emoji: "🦐", protein: "seafood" },
  { id: "prepared", name: "Meals & Sauces",  emoji: "🍲", protein: null },
  { id: "sides",    name: "Veggies & Sides", emoji: "🥦", protein: null },
  { id: "other",    name: "Other",           emoji: "🧊", protein: null },
];

// Added in one tap from the empty freezer screen, at quantity 0. The optional
// third and fourth entries are what the item is counted in, and a note.
const THIGH_NOTE = "Costco bag = 6 packs of 3–5";
const FREEZER_STARTER = [
  ["chicken", "Chicken thighs (bone-in, skin-on)", "pack", THIGH_NOTE],
  ["chicken", "Chicken thighs (skinless)", "pack", THIGH_NOTE],
  ["chicken", "Chicken breasts"], ["chicken", "Chicken legs"], ["chicken", "Whole chicken"],
  ["beef", "Ribeye steaks"], ["beef", "Filet mignon"], ["beef", "Tri-tip"],
  ["pork", "Pork tenderloin"], ["pork", "Pork chops"],
  ["lamb", "Lamb loin chops"], ["lamb", "Rack of lamb"],
  ["seafood", "Shrimp"], ["seafood", "Assorted seafood"],
  ["prepared", "Marinara sauce"], ["prepared", "Tomato basil soup"],
  ["sides", "Cheesy garlic bread"], ["sides", "Mixed veggies"],
];

// More names that only feed the autofill, so typing "bac" offers "Bacon".
const FREEZER_COMMON = [
  ["chicken", "Chicken tenders"], ["chicken", "Chicken wings"], ["chicken", "Ground chicken"], ["chicken", "Chicken sausage"], ["chicken", "Turkey"],
  ["beef", "Ground beef"], ["beef", "Chuck roast"], ["beef", "Brisket"], ["beef", "New York strip"], ["beef", "Sirloin"], ["beef", "Short ribs"],
  ["beef", "Stew meat"], ["beef", "Burger patties"], ["beef", "Meatballs"], ["beef", "Flank steak"],
  ["pork", "Bacon"], ["pork", "Italian sausage"], ["pork", "Breakfast sausage"], ["pork", "Pork shoulder"], ["pork", "Pork ribs"], ["pork", "Ham"], ["pork", "Ground pork"], ["pork", "Hot dogs"],
  ["lamb", "Ground lamb"], ["lamb", "Lamb shanks"], ["lamb", "Leg of lamb"],
  ["seafood", "Salmon"], ["seafood", "Tilapia"], ["seafood", "Cod"], ["seafood", "Halibut"], ["seafood", "Scallops"], ["seafood", "Crab legs"],
  ["seafood", "Lobster tails"], ["seafood", "Mahi mahi"], ["seafood", "Ahi tuna"], ["seafood", "Fish sticks"],
  ["prepared", "Chili"], ["prepared", "Chicken stock"], ["prepared", "Beef stock"], ["prepared", "Spaghetti sauce"], ["prepared", "Lasagna"],
  ["prepared", "Pizza"], ["prepared", "Burritos"], ["prepared", "Tamales"], ["prepared", "Enchiladas"], ["prepared", "Mac and cheese"], ["prepared", "Soup"],
  ["sides", "Broccoli"], ["sides", "Green beans"], ["sides", "Corn"], ["sides", "Peas"], ["sides", "Hash browns"], ["sides", "French fries"],
  ["sides", "Tater tots"], ["sides", "Stir-fry veggies"], ["sides", "Cauliflower rice"], ["sides", "Dinner rolls"], ["sides", "Waffles"],
  ["other", "Ice cream"], ["other", "Frozen berries"], ["other", "Butter"], ["other", "Tortillas"], ["other", "Bread"], ["other", "Pizza dough"],
];

// Some things aren't counted one by one: thighs come in sealed packs, so the
// number means packs. Typing one of these names fills in what it's counted in.
const FREEZER_UNIT_HINTS = [[/\bthighs?\b/i, "pack"]];
const fzUnitHint = name => (FREEZER_UNIT_HINTS.find(([re]) => re.test(name)) || [])[1] || "";
const fzUnitLabel = (unit, qty) => !unit ? "" : (qty === 1 || /s$/i.test(unit) ? unit : unit + "s");

let freezerItems  = [];
let fzHideEmpty   = false;
let fzUnitTouched = false;     // true once someone types in the "counted as" box
let fzSearch      = "";
let fzEditing     = null;      // the item being edited, or null when adding
let fzCatTouched  = false;     // true once someone picks a category by hand

if (family.features.freezer) {
  onValue(ref(db, "freezer"), snap => {
    freezerItems = Object.entries(snap.val() || {}).map(([key, v]) => ({
      key, name: v.name || "", category: v.category || "other", qty: Number(v.qty) || 0, note: v.note || "",
      unit: v.unit || "",
    }));
    if (activeStore === "freezer") renderFreezer();
    if (activeStore === "recipes") renderRecipes();      // "have it" tags follow the counts
  });
}

// ── Freezer ↔ recipes ────────────────────────────────────────────
// A recipe only matches when it actually calls for what's in the freezer:
// it has to be a recipe for that protein AND its name or ingredients have to
// name the cut (thighs, ribeye, tri-tip, pork chops...). A recipe that just
// says "chicken" or "beef" is close, not the thing, so it doesn't count.
//
// Words that describe an item without saying which cut it is.
const FZ_NOISE = new Set(["chicken", "beef", "pork", "lamb", "seafood", "steak", "meat", "boneless", "skinless", "bone",
  "in", "skin", "on", "assorted", "mixed", "frozen", "fresh", "of", "the", "and", "with", "pack", "bag", "lb"]);
// Only count next to the protein: "ground beef", "whole chicken" (not ground pepper, whole milk).
const FZ_MODIFIERS = new Set(["ground", "whole"]);
// Other names for the same cut.
const FZ_SYNONYMS = { leg: ["drumstick"], tender: ["tenderloin"] };

// Lower-case, hyphens joined and spellings unified (tri-tip / tri tip, rib eye) ...
const fzNormalize = text => text.toLowerCase()
  .replace(/\btri[\s-]*tip\b/g, "tritip").replace(/\brib[\s-]*eye\b/g, "ribeye").replace(/-/g, "");
// ... then split into words with plurals trimmed.
const fzStem  = w => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);
const fzWords = text => fzNormalize(text).split(/[^a-z]+/).filter(Boolean).map(fzStem);

const fzRecipeInfo = new WeakMap();
function fzInfoOf(r) {
  let info = fzRecipeInfo.get(r);
  if (!info) {
    const text = fzNormalize(`${r.name} ${(r.ingredients || []).join(" ")}`);
    info = { text, words: new Set(fzWords(text)) };
    fzRecipeInfo.set(r, info);
  }
  return info;
}

// Words in an item's name that may be left out of a recipe: "filet" for filet
// mignon, "lamb chops" for lamb loin chops.
const FZ_OPTIONAL = new Set(["mignon", "loin"]);

// What a recipe has to say to count as calling for this item. Every word that
// identifies it is needed ("Pork rib roast" needs rib AND roast, so it isn't a
// match for "ribs"); each is a list of acceptable spellings, e.g. leg / drumstick.
//   "Chicken thighs (skinless)" -> [["thigh"]]
function fzItemNeeds(name) {
  let tokens = fzWords(name.replace(/\(.*?\)/g, " ")).filter(w => !FZ_NOISE.has(w));
  const core = tokens.filter(t => !FZ_OPTIONAL.has(t));
  if (core.length) tokens = core;
  return tokens.map(t => [t, ...(FZ_SYNONYMS[t] || [])]);
}

function freezerMatches(r) {
  if (!family.features.freezer || !freezerItems.length) return [];
  const { text, words } = fzInfoOf(r);
  return freezerItems.filter(i => {
    const protein = fzCategory(i.category).protein;
    if (i.qty <= 0 || !protein || protein !== r.protein) return false;
    const needs = fzItemNeeds(i.name);
    // An item with no cut in its name ("Assorted seafood") is matched by the protein word itself.
    return (needs.length ? needs : [[protein]]).every(options =>
      options.some(t => FZ_MODIFIERS.has(t) ? new RegExp(`\\b${t}\\s+${protein}`).test(text) : words.has(t)));
  });
}

function freezerLine(r) {
  const have = freezerMatches(r);
  if (!have.length) return null;
  const label = i => { const u = fzUnitLabel(i.unit, i.qty); return `${i.name.replace(/\s*\(.*?\)/g, "")} (${i.qty}${u ? " " + u : ""})`; };
  const shown = have.slice(0, 3).map(label).join(", ");
  return `🧊 In your freezer: ${shown}${have.length > 3 ? ` +${have.length - 3} more` : ""}`;
}

const fzCategory = id => FREEZER_CATEGORIES.find(c => c.id === id) || FREEZER_CATEGORIES[FREEZER_CATEGORIES.length - 1];
const fzClean    = s  => s.trim().replace(/\s+/g, " ").replace(/^./, c => c.toUpperCase());
const fzFind     = name => freezerItems.find(i => i.name.toLowerCase() === name.trim().toLowerCase());

function renderFreezer() {
  const list = document.getElementById("fz-list");
  list.innerHTML = "";

  const inStock = freezerItems.filter(i => i.qty > 0);
  document.getElementById("fz-summary").textContent = freezerItems.length
    ? `${inStock.length} kind${inStock.length === 1 ? "" : "s"} in stock · ${inStock.reduce((n, i) => n + i.qty, 0)} total`
    : "";
  document.getElementById("fz-hide-empty").classList.toggle("on", fzHideEmpty);

  if (!freezerItems.length) {
    list.innerHTML = '<div class="fz-empty"><div class="empty-emoji">🧊</div><h3>The freezer is empty</h3>' +
      "<p>Add things as you stock up, or start with the usual items and set how many you have.</p></div>";
    const seed = document.createElement("button");
    seed.className   = "fz-seed";
    seed.textContent = `Start with my usual items (${FREEZER_STARTER.length})`;
    seed.onclick = seedFreezer;
    list.firstChild.appendChild(seed);
    return;
  }

  const needle = fzSearch.trim().toLowerCase();
  const shown = freezerItems.filter(i =>
    (!fzHideEmpty || i.qty > 0) &&
    (!needle || `${i.name} ${i.note} ${fzCategory(i.category).name}`.toLowerCase().includes(needle)));

  if (!shown.length) {
    list.innerHTML = '<div class="fz-empty"><p>Nothing matches that.</p></div>';
    return;
  }

  FREEZER_CATEGORIES.forEach(cat => {
    const items = shown.filter(i => fzCategory(i.category).id === cat.id)
      .sort((a, b) => (b.qty > 0) - (a.qty > 0) || a.name.localeCompare(b.name));
    if (!items.length) return;

    const head = document.createElement("div");
    head.className = "fz-cat";
    head.textContent = `${cat.emoji} ${cat.name} · ${items.reduce((n, i) => n + i.qty, 0)}`;
    list.appendChild(head);

    items.forEach(item => {
      const row = document.createElement("div");
      row.className = "fz-row" + (item.qty === 0 ? " empty" : "");

      const info = document.createElement("div");
      info.className = "fz-info";
      info.onclick = () => openFreezerModal(item);
      const name = document.createElement("div");
      name.className   = "fz-name";
      name.textContent = item.name;
      info.appendChild(name);
      if (item.note) {
        const note = document.createElement("div");
        note.className   = "fz-note";
        note.textContent = item.note;
        info.appendChild(note);
      }

      const step  = document.createElement("div");
      step.className = "fz-step";
      const minus = document.createElement("button");
      minus.textContent = "−";
      minus.setAttribute("aria-label", `One less ${item.name}`);
      minus.disabled = item.qty === 0;
      minus.onclick  = () => bumpFreezer(item.key, -1);
      const qty   = document.createElement("span");
      qty.className   = "fz-qty";
      qty.textContent = item.qty;
      const unit = fzUnitLabel(item.unit, item.qty);
      if (unit) {
        const u = document.createElement("span");
        u.className   = "fz-unit";
        u.textContent = unit;
        qty.appendChild(u);
      }
      const plus  = document.createElement("button");
      plus.textContent = "+";
      plus.setAttribute("aria-label", `One more ${item.name}`);
      plus.onclick = () => bumpFreezer(item.key, 1);
      step.append(minus, qty, plus);

      row.append(info, step);
      list.appendChild(row);
    });
  });
}

// A transaction, so two phones tapping at once both count, and an item that
// was just deleted doesn't spring back to life.
function bumpFreezer(key, delta) {
  return runTransaction(ref(db, `freezer/${key}/qty`),
    cur => (typeof cur === "number" ? Math.max(0, cur + delta) : undefined));
}

async function seedFreezer() {
  const updates = {};
  FREEZER_STARTER.forEach(([category, name, unit, note]) => {
    if (fzFind(name)) return;
    updates[push(ref(db, "freezer")).key] = { name, category, qty: 0, note: note || "", unit: unit || "" };
  });
  if (!Object.keys(updates).length) { showToast("Those are already in the list"); return; }
  await update(ref(db, "freezer"), updates);
  showToast("Added — tap + to set how many you have");
}

// Autofill: what you've used before, then the usual items, then common ones.
function fzSuggestions() {
  const seen = new Map();   // lower-case name -> { name, category }
  freezerItems.forEach(i => seen.set(i.name.toLowerCase(), { name: i.name, category: i.category }));
  [...FREEZER_STARTER, ...FREEZER_COMMON].forEach(([category, name]) => {
    if (!seen.has(name.toLowerCase())) seen.set(name.toLowerCase(), { name, category });
  });
  return seen;
}

// A visible list under the name box that narrows as you type. Matches that
// start with what you typed come first, then any word that does, then any
// text that contains it; things already in the freezer come before new ones.
let fzSugIndex = -1;
let fzSugItems = [];

function fzHideSuggestions() {
  const box = document.getElementById("fz-suggest-list");
  box.classList.add("hidden");
  box.innerHTML = "";
  fzSugIndex = -1;
  fzSugItems = [];
}

function fzPickSuggestion(s) {
  document.getElementById("fz-name").value = s.name;
  document.getElementById("fz-cat").value  = s.category;      // picking a named item decides its category
  fzHideSuggestions();
  fzRefreshForm();
  const qty = document.getElementById("fz-qty");
  qty.focus();
  qty.select();
}

function fzShowSuggestions() {
  const typed = document.getElementById("fz-name").value.trim().toLowerCase();
  if (!typed || fzEditing) { fzHideSuggestions(); return; }

  const rank = name => {
    const n = name.toLowerCase();
    return n.startsWith(typed) ? 0 : n.split(/[^a-z0-9]+/).some(w => w.startsWith(typed)) ? 1 : n.includes(typed) ? 2 : 3;
  };
  const hits = [...fzSuggestions().values()]
    .map(s => ({ ...s, rank: rank(s.name), have: fzFind(s.name) }))
    .filter(s => s.rank < 3)
    .sort((a, b) => a.rank - b.rank || (!!b.have - !!a.have) || a.name.localeCompare(b.name))
    .slice(0, 5);

  // Nothing to offer, or what's typed is already the one thing on offer.
  if (!hits.length || (hits.length === 1 && hits[0].name.toLowerCase() === typed)) { fzHideSuggestions(); return; }

  fzSugItems = hits;
  fzSugIndex = -1;
  const box = document.getElementById("fz-suggest-list");
  box.innerHTML = "";
  hits.forEach(s => {
    const row = document.createElement("div");
    row.className = "fz-sug";
    row.setAttribute("role", "option");
    const label = document.createElement("span");
    label.textContent = `${fzCategory(s.category).emoji} ${s.name}`;
    const meta = document.createElement("span");
    meta.className = "fz-sug-meta";
    meta.textContent = s.have ? (s.have.qty > 0 ? `have ${s.have.qty}` : "out") : fzCategory(s.category).name;
    row.append(label, meta);
    // pointerdown, not click, so the name box keeps focus while you pick.
    row.addEventListener("pointerdown", e => { e.preventDefault(); fzPickSuggestion(s); });
    box.appendChild(row);
  });
  box.classList.remove("hidden");
}

function fzMoveSuggestion(step) {
  if (!fzSugItems.length) return false;
  fzSugIndex = (fzSugIndex + step + fzSugItems.length) % fzSugItems.length;
  [...document.querySelectorAll("#fz-suggest-list .fz-sug")].forEach((el, i) => el.classList.toggle("on", i === fzSugIndex));
  return true;
}

function fzRefreshForm() {
  const typed = document.getElementById("fz-name").value;
  const known = fzSuggestions().get(typed.trim().toLowerCase());
  // A recognised name picks its category, unless someone chose one by hand.
  if (known && !fzCatTouched && !fzEditing) document.getElementById("fz-cat").value = known.category;
  // Same for what it's counted in (thighs -> packs), unless they've typed their own.
  if (!fzUnitTouched && !fzEditing) document.getElementById("fz-unit").value = fzUnitHint(typed);
  const have = !fzEditing && typed.trim() ? fzFind(typed) : null;
  document.getElementById("fz-modal-sub").textContent =
    have ? `Already in the freezer (${have.qty}) — this adds to it.` : "";
}

function openFreezerModal(item) {
  fzEditing     = item || null;
  fzCatTouched  = !!item;
  fzUnitTouched = !!item;
  const cat = document.getElementById("fz-cat");
  cat.innerHTML = FREEZER_CATEGORIES.map(c => `<option value="${c.id}">${c.emoji} ${c.name}</option>`).join("");

  fzHideSuggestions();

  document.getElementById("fz-modal-title").textContent = item ? "✏️ Edit item" : "🧊 Add to the freezer";
  document.getElementById("fz-save").textContent        = item ? "Save" : "Add";
  document.getElementById("fz-delete").classList.toggle("hidden", !item);
  document.getElementById("fz-name").value = item ? item.name : "";
  document.getElementById("fz-qty").value  = item ? item.qty  : 1;
  document.getElementById("fz-note").value = item ? item.note : "";
  document.getElementById("fz-unit").value = item ? item.unit : "";
  cat.value = item ? fzCategory(item.category).id : (fzLastCategory || "chicken");
  document.getElementById("fz-modal-sub").textContent = "";
  document.getElementById("fz-modal-overlay").classList.remove("hidden");
  setTimeout(() => document.getElementById("fz-name").focus(), 50);
}

let fzLastCategory = null;   // new items start in the category you used last

function closeFreezerModal() {
  document.getElementById("fz-modal-overlay").classList.add("hidden");
  fzEditing = null;
}

async function saveFreezerItem() {
  const name = fzClean(document.getElementById("fz-name").value);
  const category = document.getElementById("fz-cat").value;
  const qty  = Math.max(0, Math.floor(Number(document.getElementById("fz-qty").value) || 0));
  const note = document.getElementById("fz-note").value.trim();
  const unit = document.getElementById("fz-unit").value.trim().toLowerCase();
  if (!name) { showToast("What is it?"); return; }

  if (fzEditing) {
    const key = fzEditing.key;
    if (!freezerItems.some(i => i.key === key)) { showToast("That item was removed"); closeFreezerModal(); return; }
    const clash = freezerItems.find(i => i.key !== key && i.name.toLowerCase() === name.toLowerCase());
    if (clash) { showToast(`"${name}" is already in the freezer`); return; }
    await update(ref(db, `freezer/${key}`), { name, category, qty, note, unit });
    showToast("Updated");
    closeFreezerModal();
    return;
  }

  fzLastCategory = category;
  const have = fzFind(name);
  if (have) {
    // Buying more of something you already track adds to it, not a second line.
    if (qty > 0) await bumpFreezer(have.key, qty);
    showToast(qty > 0 ? `${have.name}: now ${have.qty + qty}` : `${have.name} is already in the freezer`);
  } else {
    await push(ref(db, "freezer"), { name, category, qty, note, unit });
    showToast(`Added ${name}`);
  }
  closeFreezerModal();
}

async function deleteFreezerItem() {
  if (!fzEditing) return;
  if (!confirm(`Remove "${fzEditing.name}" from the freezer list?`)) return;
  await remove(ref(db, `freezer/${fzEditing.key}`));
  showToast("Removed");
  closeFreezerModal();
}

document.getElementById("fz-add-btn").onclick = () => openFreezerModal(null);
document.getElementById("fz-cancel").onclick  = closeFreezerModal;
document.getElementById("fz-save").onclick    = saveFreezerItem;
document.getElementById("fz-delete").onclick  = deleteFreezerItem;
document.getElementById("fz-modal-overlay").addEventListener("click", e => {
  if (e.target === document.getElementById("fz-modal-overlay")) closeFreezerModal();
});
document.getElementById("fz-name").addEventListener("input", () => { fzRefreshForm(); fzShowSuggestions(); });
document.getElementById("fz-name").addEventListener("change", fzRefreshForm);
document.getElementById("fz-name").addEventListener("blur", fzHideSuggestions);
document.getElementById("fz-name").addEventListener("keydown", e => {
  if (e.key === "ArrowDown" && fzMoveSuggestion(1))  { e.preventDefault(); return; }
  if (e.key === "ArrowUp"   && fzMoveSuggestion(-1)) { e.preventDefault(); return; }
  if (e.key === "Escape" && fzSugItems.length)       { e.stopPropagation(); fzHideSuggestions(); return; }
  if (e.key === "Enter") {
    if (fzSugIndex >= 0) fzPickSuggestion(fzSugItems[fzSugIndex]);   // Enter takes the highlighted suggestion
    else saveFreezerItem();
  }
});
document.getElementById("fz-cat").addEventListener("change", () => { fzCatTouched = true; });
document.getElementById("fz-unit").addEventListener("input", () => { fzUnitTouched = true; });
["fz-qty", "fz-unit", "fz-note"].forEach(id =>
  document.getElementById(id).addEventListener("keydown", e => { if (e.key === "Enter") saveFreezerItem(); }));
document.getElementById("fz-search").oninput = e => { fzSearch = e.target.value; renderFreezer(); };
document.getElementById("fz-hide-empty").onclick = () => { fzHideEmpty = !fzHideEmpty; renderFreezer(); };

// ── Grocery: edit an item's name ─────────────────────────────────
// A small form rather than editing in the row, because the list redraws
// whenever anyone's change syncs in, which would wipe half-typed text.
let itemEditing = null;   // { sourceId, key, text, qty } while the form is open

function openItemEdit(item) {
  const store = STORES.find(s => s.id === activeStore);
  itemEditing = { sourceId: item.sourceId, key: item.key, text: item.text, qty: item.qty };
  const input = document.getElementById("item-edit-input");
  input.value = item.text;
  document.getElementById("item-edit-qty").value = item.qty;
  document.getElementById("item-edit-save").style.background = store.color;
  document.getElementById("item-edit-overlay").classList.remove("hidden");
  setTimeout(() => { input.focus(); input.select(); }, 50);
}

function closeItemEdit() {
  document.getElementById("item-edit-overlay").classList.add("hidden");
  itemEditing = null;
}

async function saveItemEdit() {
  if (!itemEditing) return;
  const { sourceId, key, text: oldText, qty: oldQty } = itemEditing;
  const text = document.getElementById("item-edit-input").value.trim();
  const qty  = Math.min(QTY_MAX, Math.max(1, Math.floor(Number(document.getElementById("item-edit-qty").value)) || 1));

  if (!text) { showToast("Enter an item name"); return; }
  if (text === oldText && qty === oldQty) { closeItemEdit(); return; }
  // Someone may have removed it while the form was open; don't bring it back.
  if (!lists[sourceId]?.[key]) { showToast("That item was removed"); closeItemEdit(); return; }
  // Same rule as adding: no second copy of an item already on this list.
  const clash = getItems(activeStore).some(i =>
    !(i.sourceId === sourceId && i.key === key) && i.text.toLowerCase() === text.toLowerCase());
  if (clash) { showToast(`"${text}" is already on the list`); return; }

  // Only the name and quantity change, so checked-off items stay checked-off.
  // A quantity of 1 is stored as nothing (null clears the field).
  await update(ref(db, `lists/${sourceId}/${key}`), { text, qty: qty > 1 ? qty : null });
  showToast("Item updated");
  closeItemEdit();
}

document.getElementById("item-edit-cancel").onclick = closeItemEdit;
document.getElementById("item-edit-save").onclick   = saveItemEdit;
document.getElementById("item-edit-overlay").addEventListener("click", e => {
  if (e.target === document.getElementById("item-edit-overlay")) closeItemEdit();
});
["item-edit-input", "item-edit-qty"].forEach(id =>
  document.getElementById(id).addEventListener("keydown", e => {
    if (e.key === "Enter")  saveItemEdit();
    if (e.key === "Escape") closeItemEdit();
  }));

// ── Grocery: move between store tabs ────────────────────────────
let openMoveMenu = null;

function closeMoveMenu() {
  if (openMoveMenu) { openMoveMenu.remove(); openMoveMenu = null; }
}

function toggleMoveMenu(anchorEl, item) {
  if (openMoveMenu) { closeMoveMenu(); return; }
  const menu = document.createElement("div");
  menu.className = "move-menu";
  STORES.filter(s => s.id !== activeStore).forEach(s => {
    const btn = document.createElement("button");
    btn.className   = "move-menu-item";
    btn.textContent = `${s.emoji} ${s.name}`;
    btn.onclick = e => { e.stopPropagation(); moveItem(item, s.id); closeMoveMenu(); };
    menu.appendChild(btn);
  });
  anchorEl.closest(".item-row").appendChild(menu);
  openMoveMenu = menu;
}

document.addEventListener("click", e => {
  if (openMoveMenu && !openMoveMenu.contains(e.target) && !e.target.closest(".move-btn")) closeMoveMenu();
});

async function moveItem(item, destStoreId) {
  const destName = STORES.find(s => s.id === destStoreId)?.name;
  if (getItems(destStoreId).some(i => i.text.toLowerCase() === item.text.toLowerCase())) {
    showToast(`"${item.text}" is already on ${destName}`); return;
  }
  await push(ref(db, `lists/${destStoreId}`), { text: item.text, checked: item.checked, ...(item.qty > 1 ? { qty: item.qty } : {}) });
  await remove(ref(db, `lists/${item.sourceId}/${item.key}`));
  showToast(`Moved "${item.text}" to ${destName}`);
}

// ── Meals: main render ────────────────────────────────────────────
function renderMeals() {
  renderIdeas();
  renderWeekNav();
  renderWeeklyGrid();
  syncTripToggleUI();
  if (tripActive) renderTripGrid();
  else document.getElementById("trip-grid").innerHTML = "";
}

function renderWeekNav() {
  const end        = new Date(currentWeekStart);
  end.setDate(end.getDate() + 6);
  const thisMonday = getMonday(new Date());
  const isCurrent  = localDateStr(currentWeekStart) === localDateStr(thisMonday);
  document.getElementById("week-label").textContent = isCurrent
    ? "This Week" : `${displayDate(currentWeekStart)} – ${displayDate(end)}`;
}

document.getElementById("week-prev").onclick = () => {
  currentWeekStart.setDate(currentWeekStart.getDate() - 7); renderWeekNav(); renderWeeklyGrid();
};
document.getElementById("week-next").onclick = () => {
  currentWeekStart.setDate(currentWeekStart.getDate() + 7); renderWeekNav(); renderWeeklyGrid();
};

function renderWeeklyGrid() {
  const grid       = document.getElementById("weekly-grid");
  grid.innerHTML   = "";
  const weeklyData = mealPlanData?.weekly || {};
  for (let i = 0; i < 7; i++) {
    const d       = new Date(currentWeekStart);
    d.setDate(d.getDate() + i);
    const dateStr = localDateStr(d);
    grid.appendChild(buildMealCard(dateStr,
      [{ meal:"dinner", label:"Dinner", value: weeklyData[dateStr]?.dinner || "" }], "weekly"));
  }
}

function syncTripToggleUI() {
  const cb  = document.getElementById("trip-toggle-cb");
  cb.checked = tripActive;
  const cfg = mealPlanData?.trip?.config;
  const sub = document.getElementById("trip-toggle-sub");
  if (tripActive && cfg?.startDate && cfg?.endDate) sub.textContent = `${cfg.startDate} → ${cfg.endDate}`;
  else sub.textContent = "Adds breakfast & lunch planning";
  document.getElementById("trip-content").classList.toggle("hidden", !tripActive);
  if (tripActive && cfg?.startDate) document.getElementById("trip-start-date").value = cfg.startDate;
  if (tripActive && cfg?.endDate)   document.getElementById("trip-end-date").value   = cfg.endDate;
}

function renderTripGrid() {
  const grid = document.getElementById("trip-grid");
  grid.innerHTML = "";
  const cfg  = mealPlanData?.trip?.config;
  if (!cfg?.startDate || !cfg?.endDate) {
    const hint = document.createElement("p");
    hint.style.cssText = "font-size:13px;color:#aaa;text-align:center;padding:16px 0;";
    hint.textContent   = "Set your trip dates above to start planning meals.";
    grid.appendChild(hint); return;
  }
  const start    = new Date(cfg.startDate + "T00:00:00");
  const end      = new Date(cfg.endDate   + "T00:00:00");
  const daysData = mealPlanData?.trip?.days || {};
  const hdr = document.createElement("div");
  hdr.className   = "trip-section-header";
  hdr.textContent = "✈️ Trip Meals";
  grid.appendChild(hdr);
  for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const dateStr = localDateStr(d);
    const day     = daysData[dateStr] || {};
    grid.appendChild(buildMealCard(dateStr, [
      { meal:"breakfast", label:"🍳 Breakfast", value: day.breakfast || "" },
      { meal:"lunch",     label:"🥪 Lunch",     value: day.lunch     || "" },
      { meal:"dinner",    label:"🍽️ Dinner",    value: day.dinner    || "" },
    ], "trip"));
  }
}

function buildMealCard(dateStr, slots, planType) {
  const d    = new Date(dateStr + "T00:00:00");
  const card = document.createElement("div");
  card.className = "meal-day-card";
  const hdr = document.createElement("div");
  hdr.className   = "meal-day-header" + (isToday(d) ? " today" : "");
  hdr.textContent = displayDate(d) + (isToday(d) ? " · Today" : "");
  card.appendChild(hdr);
  slots.forEach(({ meal, label, value }) => {
    const slot    = document.createElement("div");
    slot.className = "meal-slot";
    const lbl = document.createElement("span");
    lbl.className   = "meal-slot-label";
    lbl.textContent = label;
    const inp = document.createElement("input");
    inp.type      = "text";
    inp.className = "meal-input" + (value ? " has-value" : "");
    inp.placeholder = `What's for ${meal}?`;
    inp.value       = value;
    const cartBtn = document.createElement("button");
    cartBtn.className   = "meal-cart-btn" + (value ? " has-value" : "");
    cartBtn.title       = "Add ingredient to grocery list";
    cartBtn.textContent = "🛒";
    inp.addEventListener("input", () => {
      const has = inp.value.trim().length > 0;
      inp.classList.toggle("has-value", has);
      cartBtn.classList.toggle("has-value", has);
    });
    // A night planned from the recipe library keeps a link back to it.
    // Typing over the text breaks that link, since it is no longer the
    // same meal — better a missing button than one that opens the
    // wrong recipe.
    const linkId = mealDay(planType, dateStr)[meal + "Recipe"];

    inp.addEventListener("change", async () => {
      const v = inp.value.trim();
      await saveMealField(planType, dateStr, meal, v);
      const linked = recipeById(linkId);
      if (linkId && (!v || !linked || v !== linked.name)) {
        await remove(ref(db, `${mealBase(planType, dateStr)}/${meal}Recipe`));
      }
    });
    cartBtn.addEventListener("click", () => { openMealModal(dateStr, meal, planType); });
    slot.appendChild(lbl); slot.appendChild(inp); slot.appendChild(cartBtn);

    const cook = cookById(mealDay(planType, dateStr)[meal + "Cook"]);
    if (value && cook) {
      const chip = document.createElement("span");
      chip.className     = "meal-cook";
      chip.textContent   = cook.name;
      chip.style.background = cook.color;
      chip.title = `${cook.name} is cooking`;
      slot.appendChild(chip);
    }

    if (value) {
      const actBtn = document.createElement("button");
      actBtn.className   = "meal-recipe-btn";
      actBtn.title       = "Open, move or clear";
      actBtn.textContent = linkId ? "📖" : "⋯";
      actBtn.addEventListener("click", () => openMealActions(planType, dateStr, meal));
      slot.appendChild(actBtn);
    }
    card.appendChild(slot);
  });
  return card;
}

async function saveMealField(planType, dateStr, meal, value) {
  const path = planType === "weekly"
    ? `mealplan/weekly/${dateStr}/${meal}`
    : `mealplan/trip/days/${dateStr}/${meal}`;
  if (value) { await set(ref(db, path), value); }
  else        { await remove(ref(db, path));     }
}

document.getElementById("trip-toggle-cb").addEventListener("change", async function() {
  if (this.checked) {
    tripActive = true;
    document.getElementById("trip-content").classList.remove("hidden");
    await set(ref(db, "mealplan/trip/config"), { active:true, startDate:"", endDate:"" });
    renderTripGrid();
  } else {
    if (!confirm("Turn off Trip Mode? This will delete all saved trip meal data.")) { this.checked = true; return; }
    tripActive = false;
    document.getElementById("trip-content").classList.add("hidden");
    document.getElementById("trip-grid").innerHTML = "";
    document.getElementById("trip-toggle-sub").textContent = "Adds breakfast & lunch planning";
    await remove(ref(db, "mealplan/trip"));
  }
});

async function saveTripDates() {
  const start = document.getElementById("trip-start-date").value;
  const end   = document.getElementById("trip-end-date").value;
  if (!start || !end) return;
  if (start > end) { showToast("End date must be after start date"); return; }
  await set(ref(db, "mealplan/trip/config"), { active:true, startDate:start, endDate:end });
  document.getElementById("trip-toggle-sub").textContent = `${start} → ${end}`;
  showToast("Trip dates saved!"); renderTripGrid();
}
document.getElementById("trip-start-date").addEventListener("change", saveTripDates);
document.getElementById("trip-end-date").addEventListener("change",   saveTripDates);

// Meal → grocery modal
function openMealModal(dateStr, meal, planType) {
  mealModalCtx = { dateStr, meal, planType }; selectedModalStore = "shopping";
  document.getElementById("meal-modal-subtitle").textContent =
    `For ${meal} on ${displayDate(new Date(dateStr + "T00:00:00"))}`;
  document.getElementById("meal-modal-item").value = "";
  const grid = document.getElementById("store-select-grid");
  grid.innerHTML = "";
  STORES.forEach(s => {
    const btn = document.createElement("button");
    btn.className   = "store-select-btn" + (s.id === selectedModalStore ? " selected" : "");
    btn.textContent = `${s.emoji} ${s.name}`;
    if (s.id === selectedModalStore) { btn.style.background = s.color; btn.style.color = "#fff"; }
    btn.onclick = () => {
      selectedModalStore = s.id;
      grid.querySelectorAll(".store-select-btn").forEach(b => { b.classList.remove("selected"); b.style.background=""; b.style.color=""; });
      btn.classList.add("selected"); btn.style.background = s.color; btn.style.color = "#fff";
    };
    grid.appendChild(btn);
  });
  document.getElementById("meal-modal-overlay").classList.remove("hidden");
  setTimeout(() => document.getElementById("meal-modal-item").focus(), 50);
}
function closeMealModal() { document.getElementById("meal-modal-overlay").classList.add("hidden"); mealModalCtx = null; }
document.getElementById("meal-modal-cancel").onclick = closeMealModal;
document.getElementById("meal-modal-overlay").addEventListener("click", e => { if (e.target===document.getElementById("meal-modal-overlay")) closeMealModal(); });
document.getElementById("meal-modal-item").addEventListener("keydown", e => { if(e.key==="Enter") document.getElementById("meal-modal-add").click(); if(e.key==="Escape") closeMealModal(); });
document.getElementById("meal-modal-add").onclick = async () => {
  const item = document.getElementById("meal-modal-item").value.trim();
  if (!item) { showToast("Enter an item name"); return; }
  await addItem(selectedModalStore, item); closeMealModal();
};

// ── Christmas: render ─────────────────────────────────────────────
function renderChristmas() {
  renderMemberTabs();
  renderChristmasItems();
}

function renderMemberTabs() {
  const container = document.getElementById("member-tabs");
  container.innerHTML = "";
  CHRISTMAS_MEMBERS.forEach(m => {
    const isActive = m.id === activeMember;
    const btn      = document.createElement("button");
    btn.className  = "member-tab" + (isActive ? " active" : "");
    btn.style.color        = isActive ? XMAS_COLOR : "#777";
    btn.style.borderBottom = isActive ? `3px solid ${XMAS_COLOR}` : "3px solid transparent";
    btn.style.fontWeight   = isActive ? "700" : "500";
    btn.textContent = `${m.emoji} ${m.name}`;
    btn.onclick = () => { activeMember = m.id; renderChristmas(); };
    container.appendChild(btn);
  });
}

function renderChristmasItems() {
  const member  = CHRISTMAS_MEMBERS.find(m => m.id === activeMember);
  const addBtn  = document.getElementById("xmas-add-btn");
  const area    = document.getElementById("christmas-items");
  if (addBtn) addBtn.textContent = `+ Add to ${member.name}'s List`;
  if (!area) return;
  area.innerHTML = "";

  const raw   = christmasData[activeMember] || {};
  const items = Object.entries(raw).map(([key, val]) => ({ key, ...val })).reverse();

  if (items.length === 0) {
    area.innerHTML = `<div class="empty-state">
      <div class="empty-emoji">🎁</div>
      <h3>${member.name}'s list is empty</h3>
      <p>Tap above to add a wish!</p>
    </div>`;
    return;
  }

  items.forEach(item => {
    const card    = document.createElement("div");
    card.className = "xmas-item-card";

    const topRow  = document.createElement("div");
    topRow.className = "xmas-item-top";
    const nameEl  = document.createElement("span");
    nameEl.className   = "xmas-item-name";
    nameEl.textContent = item.name;
    const editBtn = document.createElement("button");
    editBtn.className   = "edit-btn";
    editBtn.textContent = "✏️";
    editBtn.title       = "Edit";
    editBtn.onclick = () => openChristmasModal(item);
    const delBtn  = document.createElement("button");
    delBtn.className   = "del-btn";
    delBtn.textContent = "🗑️";
    delBtn.onclick = () => removeChristmasItem(activeMember, item.key);
    topRow.appendChild(nameEl);
    topRow.appendChild(editBtn);
    topRow.appendChild(delBtn);
    card.appendChild(topRow);

    const hasMeta = item.store || item.link;
    if (hasMeta) {
      const metaRow = document.createElement("div");
      metaRow.className = "xmas-item-meta";
      if (item.store) {
        const tag = document.createElement("span");
        tag.className   = "xmas-store-tag";
        tag.textContent = `📍 ${item.store}`;
        metaRow.appendChild(tag);
      }
      if (item.link) {
        const a = document.createElement("a");
        a.className = "xmas-link-btn";
        a.href      = safeLink(item.link);
        a.target    = "_blank";
        a.rel       = "noopener noreferrer";
        a.textContent = "🔗 View Link";
        metaRow.appendChild(a);
      }
      card.appendChild(metaRow);
    }
    area.appendChild(card);
  });
}

async function removeChristmasItem(memberId, key) {
  await remove(ref(db, `christmas/${memberId}/${key}`));
  showToast("Removed from list");
}

// Christmas modal — one form for adding a wish and for editing one.
// xmasEditing is null when adding, or which wish is being changed.
let xmasEditing = null;

document.getElementById("xmas-add-btn").onclick = () => openChristmasModal(null);
function openChristmasModal(item) {
  const member = CHRISTMAS_MEMBERS.find(m => m.id === activeMember);
  xmasEditing = item ? { memberId: activeMember, key: item.key } : null;
  document.getElementById("xmas-modal-title").textContent =
    item ? `✏️ Edit ${member.name}'s wish` : `🎄 Add to ${member.name}'s List`;
  document.getElementById("xmas-modal-add").textContent = item ? "Save changes" : "Add to List 🎁";
  document.getElementById("xmas-modal-item").value  = item ? item.name        : "";
  document.getElementById("xmas-modal-link").value  = item ? (item.link  || "") : "";
  document.getElementById("xmas-modal-store").value = item ? (item.store || "") : "";
  document.getElementById("xmas-modal-overlay").classList.remove("hidden");
  setTimeout(() => document.getElementById("xmas-modal-item").focus(), 50);
}
function closeChristmasModal() {
  document.getElementById("xmas-modal-overlay").classList.add("hidden");
  xmasEditing = null;
}
document.getElementById("xmas-modal-cancel").onclick = closeChristmasModal;
document.getElementById("xmas-modal-overlay").addEventListener("click", e => {
  if (e.target === document.getElementById("xmas-modal-overlay")) closeChristmasModal();
});
document.getElementById("xmas-modal-item").addEventListener("keydown", e => {
  if (e.key === "Enter") document.getElementById("xmas-modal-add").click();
  if (e.key === "Escape") closeChristmasModal();
});
document.getElementById("xmas-modal-add").onclick = async () => {
  const name  = document.getElementById("xmas-modal-item").value.trim();
  const link  = document.getElementById("xmas-modal-link").value.trim();
  const store = document.getElementById("xmas-modal-store").value.trim();
  if (!name) { showToast("Enter an item name"); return; }

  if (xmasEditing) {
    const { memberId, key } = xmasEditing;
    // Someone may have removed it while the form was open; don't bring it back.
    if (!christmasData[memberId]?.[key]) {
      showToast("That wish was removed");
      closeChristmasModal();
      return;
    }
    // null clears a field, so blanking the link or store really removes it.
    await update(ref(db, `christmas/${memberId}/${key}`), { name, link: link || null, store: store || null });
    showToast("Wish updated");
    closeChristmasModal();
    return;
  }

  const entry = { name };
  if (link)  entry.link  = link;
  if (store) entry.store = store;
  await push(ref(db, `christmas/${activeMember}`), entry);
  showToast(`Added to ${CHRISTMAS_MEMBERS.find(m=>m.id===activeMember)?.name}'s list! 🎁`);
  closeChristmasModal();
};

// ── Grocery: input wiring ─────────────────────────────────────────
document.getElementById("add-btn").onclick = () => {
  const inp = document.getElementById("add-input");
  addFromBar(inp.value); inp.value = ""; inp.focus();
};
document.getElementById("add-input").onkeydown = e => { if(e.key==="Enter") document.getElementById("add-btn").click(); };
document.getElementById("add-input").onfocus   = function() { const s=STORES.find(s=>s.id===activeStore); if(s) this.style.borderColor=s.color; };
document.getElementById("add-input").onblur    = function() { const s=STORES.find(s=>s.id===activeStore); if(s) this.style.borderColor=s.color+"40"; };
document.getElementById("fav-toggle").onclick  = () => { showFavs = !showFavs; render(); };
document.getElementById("favs-add-btn").onclick = () => {
  document.getElementById("favs-new-row").classList.toggle("hidden");
  document.getElementById("favs-new-input").focus();
};
document.getElementById("favs-new-save").onclick = () => {
  const inp = document.getElementById("favs-new-input");
  const val = inp.value.trim(); if(!val) return;
  if (!favorites[activeStore]) favorites[activeStore] = [];
  favorites[activeStore].push(val); saveFavs(); inp.value = "";
  document.getElementById("favs-new-row").classList.add("hidden");
  showToast(`Added "${val}" to favorites`); renderFavs(); renderAddBar();
};
document.getElementById("favs-new-cancel").onclick = () => {
  document.getElementById("favs-new-input").value = "";
  document.getElementById("favs-new-row").classList.add("hidden");
};
document.getElementById("favs-new-input").onkeydown = e => {
  if(e.key==="Enter")  document.getElementById("favs-new-save").click();
  if(e.key==="Escape") document.getElementById("favs-new-cancel").click();
};


// ════════════════════════════════════════════════════════════════
// DINNER IDEAS — "Plan my week" wizard and go-to meals
//
// Planning a rigid Monday-to-Sunday never stuck, so this is looser: a few
// questions produce a short LIST of dinners for the week (not tied to days).
// Each idea can be swapped, dropped, ticked off when cooked, or dropped onto
// a night. Ideas come from the family's own recipes AND from "go-to meals" -
// the things you cook without a recipe (ribeye, BBQ chicken...). There is no
// pantry inventory: before anything reaches the grocery list you just untick
// what's already in the house.
//
// Stored per family:
//   gotos/{id}        = { name, items: ["shopping item", ...] }
//   dinnerIdeas/{id}  = { name, kind: recipe|goto|note, refId, order, cooked, day }
// ════════════════════════════════════════════════════════════════

// What Johnson's past meal plans showed they cook without a recipe.
const GOTO_STARTER = familyId !== "johnson" ? [] : [
  ["Ribeye",                   ["Ribeye steaks"]],
  ["Tri tip",                  ["Tri-tip roast"]],
  ["Ribs",                     ["Pork ribs", "BBQ sauce"]],
  ["Hamburgers",               ["Ground beef", "Hamburger buns"]],
  ["Cheddar ranch burgers",    ["Ground beef", "Cheddar cheese", "Ranch seasoning", "Hamburger buns"]],
  ["Hawaiian grilled chicken", ["Chicken breasts", "Pineapple"]],
  ["BBQ chicken",              ["Chicken", "BBQ sauce"]],
  ["Smoked lamb chops",        ["Lamb chops"]],
  ["Spaghetti",                ["Spaghetti noodles", "Pasta sauce", "Ground beef"]],
  ["Chicken Alfredo",          ["Chicken breasts", "Fettuccine", "Alfredo sauce"]],
  ["Street tacos",             ["Tortillas", "Taco meat", "Cilantro", "Limes"]],
  ["Fried rice",               ["Rice", "Eggs", "Mixed veggies"]],
];

let gotos       = [];     // go-to meals, live from Firebase
let dinnerIdeas = [];     // this week's ideas, live from Firebase
let gotoEditing = null;   // null | { key|null }
let sheetRender = null;   // redraws the open bottom sheet
let sheetKind   = null;

const asList = v => Array.isArray(v) ? v.filter(Boolean) : Object.values(v || {}).filter(Boolean);

onValue(ref(db, "gotos"), snap => {
  gotos = Object.entries(snap.val() || {}).map(([key, v]) => ({
    key, name: v.name || "", items: asList(v.items).map(String),
  })).filter(g => g.name).sort((a, b) => a.name.localeCompare(b.name));
  if (activeStore === "meals") renderIdeas();
  if (sheetRender && sheetKind === "gotos") sheetRender();
});

onValue(ref(db, "dinnerIdeas"), snap => {
  dinnerIdeas = Object.entries(snap.val() || {}).map(([key, v]) => ({
    key, name: v.name || "", kind: v.kind || "note", refId: v.refId || "",
    order: Number(v.order) || 0, cooked: v.cooked === true, day: v.day || "",
    // Only "idea" dinners (thought up by Claude) carry their own recipe.
    week: v.week || "",
    blurb: v.blurb || "", time: v.time || "", ingredients: asList(v.ingredients).map(String), steps: asList(v.steps).map(String),
  })).filter(i => i.name).sort((a, b) => a.order - b.order);
  if (activeStore === "meals") renderIdeas();
  if (sheetRender && sheetKind === "shop") sheetRender();
});

// ── Small DOM helper and the shared bottom sheet ─────────────────
function dwEl(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function openSheet(kind, title, render) {
  sheetKind = kind; sheetRender = render;
  document.getElementById("sheet-title").textContent = title;
  document.getElementById("sheet-overlay").classList.remove("hidden");
  render();
}
function sheetBody() {
  const b = document.getElementById("sheet-body");
  b.innerHTML = "";
  return b;
}
function closeSheet() {
  document.getElementById("sheet-overlay").classList.add("hidden");
  sheetRender = null; sheetKind = null; gotoEditing = null;
}
document.getElementById("sheet-close").onclick = closeSheet;
document.getElementById("sheet-overlay").addEventListener("click", e => {
  if (e.target === document.getElementById("sheet-overlay")) closeSheet();
});

function dwPill(label, on, onclick, cls = "dw-pill") {
  const b = dwEl("button", cls + (on ? " on" : ""), label);
  b.type = "button"; b.onclick = onclick;
  return b;
}

// ── Names ────────────────────────────────────────────────────────
// "Ribeye, veggies," and "Chicken Alfredo - Sierra" are both just the meal's name.
const dwClean = s => String(s || "").split(/\s[-\u2013\u2014]\s|,/)[0].trim().replace(/^./, c => c.toUpperCase());
const dwKey   = s => String(s || "").toLowerCase().replace(/[^a-z]+/g, "").replace(/s$/, "");
// Same meal under two names: one name contains the other ("Smoked lamb chops" / "Smoked Lamb Chops on Pellet Grill Recipe").
function dwSame(a, b) {
  const x = dwKey(dwClean(a)), y = dwKey(dwClean(b));
  return x === y || (Math.min(x.length, y.length) >= 8 && (x.includes(y) || y.includes(x)));
}
const DW_NOT_MEAL =/^(out|leftovers?|eating out|eat out|take ?out|test|none|n\/a|game|at\b|dinner out|restaurant)/i;

// Which protein a go-to is about, so the freezer can match it and a week
// doesn't end up all chicken.
function gotoProtein(name) {
  const n = name.toLowerCase();
  if (/chicken|turkey/.test(n))                          return "chicken";
  if (/lamb/.test(n))                                    return "lamb";
  if (/shrimp|salmon|fish|seafood|gamba|prawn|crab|scallop|lobster/.test(n)) return "seafood";
  if (/ribeye|rib eye|steak|tri.?tip|burger|brisket|filet|beef|taco|spaghetti|meatball/.test(n)) return "beef";
  if (/pork|ribs|bacon|sausage|ham\b|chops?/.test(n))    return "pork";
  return "";
}

// ── Go-to suggestions from past plans ────────────────────────────
function gotoSuggestions() {
  const have = new Set(gotos.map(g => dwKey(g.name)));
  const found = new Map();
  Object.values(mealPlanData.weekly || {}).forEach(day => {
    const t = day && day.dinner;
    if (!t || day.dinnerRecipe || day.dinnerCook === "out") return;
    const name = dwClean(t);
    if (name.length < 3 || DW_NOT_MEAL.test(name)) return;
    const k = dwKey(name);
    if (have.has(k)) return;
    const e = found.get(k) || { name, n: 0 };
    e.n++; found.set(k, e);
  });
  return [...found.values()].sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
}

async function saveGoto(key, name, items) {
  const data = { name, items };
  if (key) await set(ref(db, `gotos/${key}`), data);
  else     await push(ref(db, "gotos"), data);
}

// ── Go-to meals sheet ────────────────────────────────────────────
function openGotoSheet() {
  openSheet("gotos", "Go-to meals", renderGotoSheet);
}

function renderGotoSheet() {
  const body = sheetBody();
  body.appendChild(dwEl("p", "dw-note",
    "Meals you make without a recipe. They get mixed in when you plan a week. Shopping items are optional."));

  if (gotoEditing) {
    const cur = gotoEditing.key ? gotos.find(g => g.key === gotoEditing.key) : null;
    const form = dwEl("div", "dw-form");
    const nameIn = dwEl("input", "dw-input");
    nameIn.placeholder = "Meal name (BBQ chicken, Ribeye...)";
    nameIn.value = cur ? cur.name : "";
    const itemsIn = dwEl("textarea", "dw-input dw-area");
    itemsIn.placeholder = "Shopping items, one per line (optional)";
    itemsIn.value = cur ? cur.items.join("\n") : "";
    const row = dwEl("div", "dw-row");
    const save = dwEl("button", "dw-btn", "Save");
    save.onclick = async () => {
      const name = dwClean(nameIn.value);
      if (!name) { showToast("Give it a name"); return; }
      const dup = gotos.find(g => dwKey(g.name) === dwKey(name) && g.key !== (cur && cur.key));
      if (dup) { showToast(`"${dup.name}" is already a go-to`); return; }
      const items = itemsIn.value.split(/\n|,/).map(s => s.trim()).filter(Boolean);
      await saveGoto(cur ? cur.key : null, name, items);
      gotoEditing = null; renderGotoSheet();
    };
    const cancel = dwEl("button", "dw-btn ghost", "Cancel");
    cancel.onclick = () => { gotoEditing = null; renderGotoSheet(); };
    row.append(save, cancel);
    form.append(nameIn, itemsIn, row);
    body.appendChild(form);
    setTimeout(() => nameIn.focus(), 50);
    return;
  }

  const add = dwEl("button", "dw-btn", "+ Add a go-to meal");
  add.onclick = () => { gotoEditing = { key: null }; renderGotoSheet(); };
  body.appendChild(add);

  body.appendChild(dwEl("div", "rx-h", `Your go-to meals (${gotos.length})`));
  if (!gotos.length) {
    body.appendChild(dwEl("p", "dw-note", "None yet."));
    if (GOTO_STARTER.length) {
      const seed = dwEl("button", "dw-btn ghost", `Start with my usual ${GOTO_STARTER.length}`);
      seed.onclick = async () => {
        await Promise.all(GOTO_STARTER.map(([name, items]) => saveGoto(null, name, items)));
        showToast("Added your usual go-to meals");
      };
      body.appendChild(seed);
    }
  }
  gotos.forEach(g => {
    const row = dwEl("div", "dw-item");
    const txt = dwEl("div", "dw-item-main");
    txt.appendChild(dwEl("div", "dw-item-name", g.name));
    if (g.items.length) txt.appendChild(dwEl("div", "dw-item-sub", g.items.join(", ")));
    const edit = dwEl("button", "idea-act", "✏️");
    edit.title = "Edit";
    edit.onclick = () => { gotoEditing = { key: g.key }; renderGotoSheet(); };
    const del = dwEl("button", "idea-act", "🗑️");
    del.onclick = async () => { await remove(ref(db, `gotos/${g.key}`)); showToast(`Removed "${g.name}"`); };
    row.append(txt, edit, del);
    body.appendChild(row);
  });

  const sugg = gotoSuggestions();
  if (sugg.length) {
    body.appendChild(dwEl("div", "rx-h", "From your past meal plans"));
    body.appendChild(dwEl("p", "dw-note", "Tap any you want to keep as a go-to."));
    const chips = dwEl("div", "dw-pills");
    sugg.forEach(s => {
      const b = dwPill(`+ ${s.name}${s.n > 1 ? ` \u00d7${s.n}` : ""}`, false, async () => {
        await saveGoto(null, s.name, []);
        showToast(`Added "${s.name}" \u2014 tap \u270F\uFE0F to add shopping items`);
      });
      chips.appendChild(b);
    });
    body.appendChild(chips);
  }
}

// ── Drafting a week ──────────────────────────────────────────────
const DW_VIBES = [
  ["quick", "⚡ Quick & easy"], ["fav", "⭐ Our favorites"], ["new", "🆕 Something new"],
  ...(family.features.freezer ? [["freezer", "🧊 Use the freezer"]] : []),
];
const DW_MIX = [["go", "Mostly go-tos"], ["balanced", "A bit of both"], ["recipes", "Mostly recipes"]];

const dw = { opts: { n: 5, vibes: new Set(), mix: "balanced", fresh: 1, week: 0, text: "" }, step: "ask", draft: [] };

// Meals made in the last two weeks (or already planned ahead) sit out.
// Which week is being planned: 0 = this week, 1 = next. Planning on a weekend
// is almost always for the week ahead, so that's the default then.
const dwDefaultWeek = () => [0, 6].includes(new Date().getDay()) ? 1 : 0;

function dwWeekRange(offset) {
  const d = weekDates(offset).map(s => new Date(s + "T00:00:00"));
  const md = x => x.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return `${md(d[0])} \u2013 ${md(d[6])}`;
}

function dwRecent(weekOffset) {
  const names = new Set(), ids = new Set();
  const monday = new Date(weekDates(weekOffset || 0)[0] + "T00:00:00");
  const from = new Date(monday); from.setDate(from.getDate() - 14);
  const to   = new Date(monday); to.setDate(to.getDate() + 6);
  const a = localDateStr(from), b = localDateStr(to);
  Object.entries(mealPlanData.weekly || {}).forEach(([d, v]) => {
    if (d < a || d > b || !v || !v.dinner) return;
    names.add(dwKey(dwClean(v.dinner)));
    if (v.dinnerRecipe) ids.add(v.dinnerRecipe);
  });
  return { names, ids };
}

// "tacos, no fish, chicken alfredo" -> things to include and words to avoid.
function dwParse(text) {
  const wants = [], avoid = [];
  String(text || "").split(/[,;\n]+/).map(s => s.trim().toLowerCase()).filter(Boolean).forEach(p => {
    const m = p.match(/^(?:no|not|skip|without|avoid|nothing with)\s+(.+)$/);
    if (m) avoid.push(m[1].replace(/s$/, ""));
    else   wants.push(p);
  });
  return { wants, avoid };
}

function dwPool(opts) {
  const recent = dwRecent(opts.week);
  const { avoid } = dwParse(opts.text);
  const blocked = (text, protein) => avoid.some(w => text.toLowerCase().includes(w) || protein === w);
  const out = [];
  gotos.forEach(g => {
    const obj = { name: g.name, ingredients: g.items, protein: gotoProtein(g.name) };
    if (blocked(g.name + " " + g.items.join(" "), obj.protein)) return;
    out.push({ kind: "goto", name: g.name, refId: g.key, obj, recent: recent.names.has(dwKey(dwClean(g.name))) });
  });
  allRecipes().forEach(r => {
    if (/breakfast|dessert/.test(r.dish || "")) return;
    // Rubs, sauces and sides aren't dinners, and a stub recipe has nothing to shop for.
    // A meatless "other main" is usually a drink, side or sauce, so meatless needs a real dish type.
    if (r.protein === "meatless" && !/pasta|mexican|soup|casserole|sandwich|asian|salad/.test(r.dish || "")) return;
    if (r.protein === "none" || (r.ingredients || []).length < 3 ||
        /\b(rub|sauce|dressing|marinade|seasoning|dip|glaze|salsa)\s*$/i.test(r.name) ||
        /\b(baked beans|pancakes?|waffles?|smokies|cocoa|cookies?|brownies?|muffins?|punch|lemonade|smoothie|coleslaw)\b/i.test(r.name)) return;
    const n = ratingOf(r);
    if (n > 0 && n <= 2) return;                       // you told us you didn't love it
    if (blocked(r.name + " " + (r.ingredients || []).join(" "), r.protein)) return;
    out.push({ kind: "recipe", name: r.name, refId: r.id, obj: r,
      recent: recent.ids.has(r.id) || recent.names.has(dwKey(dwClean(r.name))) });
  });
  return out;
}

function dwScore(c, opts) {
  const o = c.obj, why = [];
  let s = Math.random();
  const rate = c.kind === "recipe" ? ratingOf(o) : 0;
  if (rate >= 4) { s += opts.vibes.has("fav") ? 1.2 : 0.35; why.push("⭐ favorite"); }
  if (opts.vibes.has("new") && c.kind === "recipe" && !rate) { s += 1; why.push("🆕 not tried yet"); }
  const fz = family.features.freezer && freezerMatches(o).length > 0;
  if (fz) { s += opts.vibes.has("freezer") ? 2 : 0.3; why.push("🧊 in the freezer"); }
  const t = c.kind === "goto" ? 30 : totalMinutes(o);
  if (opts.vibes.has("quick")) { if (t && t <= 45) { s += 1; why.push("⚡ quick"); } else if (t > 60) s -= 0.8; }
  if (c.recent) s -= 3;
  c.why = why;
  return s;
}

function dwItem(c) {
  return { kind: c.kind, name: c.name, refId: c.refId || "", protein: c.obj ? (c.obj.protein || "") : "", why: c.why || [] };
}

// Pick `count` more dinners that aren't already in `keep`: best-scoring first,
// mixed between go-tos and recipes as asked, and no more than two of one protein.
function dwDraft(opts, count, keep) {
  if (count <= 0) return [];
  const pool = dwPool(opts).filter(c => !dwPassed.has(dwKey(dwClean(c.name))) && !keep.some(k => dwSame(k.name, c.name)));
  pool.forEach(c => { c.score = dwScore(c, opts); });
  pool.sort((a, b) => b.score - a.score);

  const share  = { go: 0.7, balanced: 0.4, recipes: 0.15 }[opts.mix] || 0.4;
  const total  = keep.length + count;
  const wantGo = Math.round(total * share) - keep.filter(k => k.kind === "goto").length;

  const picks = [], prot = {};
  keep.forEach(k => { if (k.protein) prot[k.protein] = (prot[k.protein] || 0) + 1; });
  const take = (kind, limit, cap) => {
    for (const c of pool) {
      if (picks.length >= count || limit <= 0) break;
      if ((kind && c.kind !== kind) || picks.includes(c)) continue;
      if (picks.some(p => dwSame(p.name, c.name))) continue;       // "Smoked lamb chops" and its recipe
      const p = c.obj.protein;
      if (cap && p && p !== "meatless" && (prot[p] || 0) >= 2) continue;
      picks.push(c); limit--;
      if (p) prot[p] = (prot[p] || 0) + 1;
    }
  };
  take("goto",   Math.max(0, wantGo), true);
  take("recipe", count - picks.length, true);
  take("goto",   count - picks.length, true);
  take(null,     count - picks.length, false);          // short of options: relax the protein cap
  return picks.map(dwItem);
}

// Dinners you swapped away or dropped. They stay out of every later swap, so
// tapping 🔄 keeps walking through new ideas instead of bouncing between the
// same two. Once everything has been offered, it starts over.
const dwPassed = new Set();
const dwPass   = name => dwPassed.add(dwKey(dwClean(name)));

// One replacement dinner. `keep` is the rest of the week, `current` the dinner
// being replaced (or null when just adding one).
function dwNext(opts, keep, current) {
  if (current) dwPass(current.name);
  let pick = dwDraft(opts, 1, keep)[0];
  if (!pick && dwPassed.size) {
    dwPassed.clear();
    if (current) dwPass(current.name);
    pick = dwDraft(opts, 1, keep)[0];
    if (pick) showToast("That's everything \u2014 starting over");
  }
  return pick || null;
}

function dwBuild(opts) {
  const { wants } = dwParse(opts.text);
  const pool  = dwPool(opts);
  const items = [];
  wants.forEach(w => {
    if (items.length >= opts.n) return;
    const hit = pool.filter(c => c.name.toLowerCase().includes(w))
      .sort((a, b) => (b.kind === "goto") - (a.kind === "goto") || ratingOf(b.obj) - ratingOf(a.obj))[0];
    if (hit && items.some(i => i.name === hit.name)) return;
    items.push(hit ? dwItem(hit) : { kind: "note", name: w.replace(/^./, c => c.toUpperCase()), refId: "", protein: "", why: ["you asked for it"] });
  });
  return items.concat(dwDraft(opts, opts.n - items.length, items));
}

// ── New ideas from Claude (api/dinner-ideas.js) ──────────────────
// Dishes not in the recipe box. They carry their own ingredients and steps
// and can be saved to the recipes with one tap once they've earned it.
const dwFreshSeen = new Set();       // names already offered, so they don't come back
const dwShuffle = list => list.map(x => [Math.random(), x]).sort((a, b) => a[0] - b[0]).map(p => p[1]);

async function dwFetchIdeas(opts, count, keep) {
  if (count <= 0) return [];
  const liked = [...allRecipes().filter(r => ratingOf(r) >= 4).map(r => r.name), ...gotos.map(g => g.name)];
  const avoid = dwParse(opts.text).avoid.map(a => "no " + a).join(", ");
  const body = {
    count: Math.min(3, count),
    vibes: [...opts.vibes],
    text:  avoid,
    liked: dwShuffle(liked).slice(0, 20),
    have:  [...keep.map(k => k.name), ...dinnerIdeas.map(i => i.name), ...dwFreshSeen].slice(-60),
    freezer: opts.vibes.has("freezer")
      ? freezerItems.filter(i => i.qty > 0).map(i => i.name.replace(/\s*\(.*?\)/g, "")) : [],
  };
  try {
    const res  = await fetch("/api/dinner-ideas", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { showToast(data.error || "Couldn't get new ideas just now"); return []; }
    return (data.ideas || []).map(i => {
      dwFreshSeen.add(i.name);
      return { kind: "idea", name: i.name, refId: "", protein: "", why: ["✨ new idea", i.time].filter(Boolean),
        blurb: i.blurb, time: i.time, ingredients: i.ingredients, steps: i.steps };
    });
  } catch {
    showToast("Couldn't reach the idea maker");
    return [];
  }
}

// A whole draft: your own dinners plus however many new ideas were asked for.
// If the new ideas can't be fetched, your own dinners fill in.
async function dwBuildAll(opts) {
  const fresh = Math.min(opts.fresh || 0, opts.n);
  const items = dwBuild({ ...opts, n: opts.n - fresh });
  const made  = await dwFetchIdeas(opts, fresh, items);
  const all   = items.concat(made);
  return all.concat(dwDraft(opts, opts.n - all.length, all));
}

// The record that goes into dinnerIdeas for a pick.
const ideaRecord = (x, order) => ({
  name: x.name, kind: x.kind, order, cooked: false,
  ...(x.refId ? { refId: x.refId } : {}),
  ...(x.kind === "idea" ? { blurb: x.blurb || "", time: x.time || "", ingredients: x.ingredients || [], steps: x.steps || [] } : {}),
});

// Busy state for a button while something is being fetched.
async function dwBusy(btn, label, work) {
  const was = btn.textContent;
  btn.disabled = true; btn.textContent = label;
  try { return await work(); }
  finally { btn.disabled = false; btn.textContent = was; }
}

// ── The wizard ───────────────────────────────────────────────────
function openWizard() {
  dw.step = "ask"; dw.draft = []; dwPassed.clear();
  dw.opts.week = dwDefaultWeek();
  openSheet("wizard", "Plan my week", renderWizard);
}

function renderWizard() {
  const body = sheetBody();
  const o = dw.opts;

  if (dw.step === "ask") {
    body.appendChild(dwEl("div", "rx-h", "Which week are we planning?"));
    const wRow = dwEl("div", "dw-pills");
    [0, 1].forEach(off => wRow.appendChild(dwPill(
      `${WEEK_LABELS[off]} \u00b7 ${dwWeekRange(off)}`, o.week === off, () => { o.week = off; renderWizard(); })));
    body.appendChild(wRow);

    body.appendChild(dwEl("div", "rx-h", "How many dinners do we need?"));
    const nRow = dwEl("div", "dw-pills");
    [2, 3, 4, 5, 6, 7].forEach(n => nRow.appendChild(dwPill(String(n), o.n === n, () => { o.n = n; renderWizard(); })));
    body.appendChild(nRow);
    body.appendChild(dwEl("p", "dw-note", "Skip nights you're out or having leftovers. Ideas aren't tied to days."));

    body.appendChild(dwEl("div", "rx-h", "What kind of week?"));
    const vRow = dwEl("div", "dw-pills");
    DW_VIBES.forEach(([id, label]) => vRow.appendChild(dwPill(label, o.vibes.has(id), () => {
      if (o.vibes.has(id)) o.vibes.delete(id); else o.vibes.add(id);
      renderWizard();
    })));
    body.appendChild(vRow);

    // The mix only means something once there are go-to meals to mix in.
    if (gotos.length) {
      body.appendChild(dwEl("div", "rx-h", "Go-to meals or recipes?"));
      const mRow = dwEl("div", "dw-pills");
      DW_MIX.forEach(([id, label]) => mRow.appendChild(dwPill(label, o.mix === id, () => { o.mix = id; renderWizard(); })));
      body.appendChild(mRow);
    }
    const link = dwEl("button", "dw-link",
      gotos.length ? `Go-to meals: ${gotos.length} saved \u00b7 manage` : "No go-to meals yet \u00b7 add some");
    link.onclick = () => { closeSheet(); openGotoSheet(); };
    body.appendChild(link);

    body.appendChild(dwEl("div", "rx-h", "New ideas from Claude"));
    const fRow = dwEl("div", "dw-pills");
    [[0, "None"], [1, "1"], [2, "2"], [3, "3"]].forEach(([n, label]) =>
      fRow.appendChild(dwPill(label, o.fresh === n, () => { o.fresh = n; renderWizard(); })));
    body.appendChild(fRow);
    body.appendChild(dwEl("p", "dw-note", "Dishes that aren't in your recipes yet. If you like one, save it to your recipes."));

    body.appendChild(dwEl("div", "rx-h", "Anything specific? (optional)"));
    const txt = dwEl("input", "dw-input");
    txt.placeholder = "tacos one night, no fish\u2026";
    txt.value = o.text;
    txt.oninput = () => { o.text = txt.value; };
    txt.onkeydown = e => { if (e.key === "Enter") go.click(); };
    body.appendChild(txt);

    const go = dwEl("button", "dw-btn big", "Show me a week");
    go.onclick = () => dwBusy(go, o.fresh ? "Thinking up ideas\u2026" : "One sec\u2026", async () => {
      const draft = await dwBuildAll(o);
      if (!draft.length) { showToast("Nothing to pick from yet \u2014 add some go-to meals or recipes"); return; }
      dw.draft = draft; dw.step = "draft"; renderWizard();
    });
    body.appendChild(go);
    return;
  }

  if (dw.step === "draft") {
    body.appendChild(dwEl("div", "rx-h", `${dw.draft.length} dinner${dw.draft.length === 1 ? "" : "s"} \u2014 swap anything you don't like`));
    dw.draft.forEach((it, i) => {
      const row = dwEl("div", "dw-item");
      const main = dwEl("div", "dw-item-main");
      main.appendChild(dwEl("div", "dw-item-name", it.name));
      const sub = [it.kind === "goto" ? "go-to" : it.kind === "recipe" ? "recipe" : "", ...it.why].filter(Boolean).join(" \u00b7 ");
      if (sub) main.appendChild(dwEl("div", "dw-item-sub", sub));
      if (it.kind === "idea" && it.blurb) main.appendChild(dwEl("div", "dw-item-sub", it.blurb));
      const swap = dwEl("button", "idea-act", "🔄"); swap.title = "Swap for something else";
      swap.onclick = () => dwBusy(swap, "\u2026", async () => {
        const rest = dw.draft.filter(x => x !== it);
        let next = null;
        if (it.kind === "idea") { dwPass(it.name); next = (await dwFetchIdeas(o, 1, rest))[0] || null; }
        if (!next) next = dwNext(o, rest, it);
        const at = dw.draft.indexOf(it);
        if (!next || at < 0) { if (!next) showToast("No other ideas to swap in"); return; }
        dw.draft[at] = next; renderWizard();
      });
      const del = dwEl("button", "idea-act", "✕"); del.title = "Drop it";
      del.onclick = () => { dwPass(it.name); dw.draft.splice(i, 1); renderWizard(); };
      row.append(main, swap, del);
      body.appendChild(row);
    });

    const more = dwEl("button", "dw-btn ghost", "+ One more");
    more.onclick = () => {
      const next = dwNext(o, dw.draft, null);
      if (!next) { showToast("No more ideas to add"); return; }
      dw.draft.push(next); renderWizard();
    };
    const fresh = dwEl("button", "dw-btn ghost", "✨ A new idea");
    fresh.onclick = () => dwBusy(fresh, "Thinking\u2026", async () => {
      const got = (await dwFetchIdeas(o, 1, dw.draft))[0];
      if (got) { dw.draft.push(got); renderWizard(); }
    });
    const again = dwEl("button", "dw-btn ghost", "🎲 Try a different week");
    again.onclick = () => dwBusy(again, "Thinking\u2026", async () => {
      dw.draft.forEach(it => dwPass(it.name));
      dw.draft = await dwBuildAll(o); renderWizard();
    });
    const row2 = dwEl("div", "dw-row"); row2.append(more, fresh, again);
    body.appendChild(row2);

    if (dinnerIdeas.some(i => !i.cooked)) {
      body.appendChild(dwEl("p", "dw-note", "Saving replaces the ideas you have now."));
    }
    const save = dwEl("button", "dw-btn big", "Save this week");
    save.disabled = !dw.draft.length;
    save.onclick = async () => { await saveIdeas(dw.draft, weekDates(o.week)[0]); dw.step = "done"; renderWizard(); };
    const back = dwEl("button", "dw-link", "\u2190 Change my answers");
    back.onclick = () => { dw.step = "ask"; renderWizard(); };
    body.append(save, back);
    return;
  }

  // done
  body.appendChild(dwEl("div", "dw-done-emoji", "🎉"));
  body.appendChild(dwEl("div", "dw-done-title", `Your week is saved \u00b7 ${dwWeekRange(dw.opts.week)}`));
  body.appendChild(dwEl("p", "dw-note center", "It's at the top of the Meals tab. Swap dinners or tick them off whenever."));
  renderNightPicker(body);
  const shop = dwEl("button", "dw-btn big", "🛒 Check what we need to buy");
  shop.onclick = () => { closeSheet(); openShopCheck(); };
  const close = dwEl("button", "dw-btn ghost", "Done");
  close.onclick = closeSheet;
  body.append(shop, close);
}

async function saveIdeas(list, week) {
  const obj = {};
  list.forEach((x, i) => {
    const key = push(ref(db, "dinnerIdeas")).key;
    obj[key] = { ...ideaRecord(x, i), week };
  });
  await set(ref(db, "dinnerIdeas"), list.length ? obj : null);
}

async function addIdea(item, order) {
  const week = (dinnerIdeas.find(i => i.week) || {}).week;
  await push(ref(db, "dinnerIdeas"), { ...ideaRecord(item, order), ...(week ? { week } : {}) });
}

// A Claude-made dinner earns a place in the recipes with one tap. It then
// becomes a normal recipe idea, so the recipe opens from the card as usual.
async function saveIdeaAsRecipe(idea) {
  const guess = rxfGuess([idea.name, ...idea.ingredients, ...idea.steps].join("\n"));
  const entry = {
    name: idea.name, serves: "4", prep: "", cook: idea.time, cookLabel: "cook",
    protein: guess.protein, dish: guess.dish, method: guess.method,
    category: guess.dish === "dessert" ? "dessert" : guess.dish === "breakfast" ? "breakfast" : "main",
    ingredients: idea.ingredients, steps: idea.steps,
    source: "Dinner idea from Claude", updatedAt: Date.now(), addedBy: familyId,
  };
  const saved = await push(ref(recipesDb, "customRecipes"), entry);
  await set(ref(db, `dinnerIdeas/${idea.key}`), {
    ...ideaRecord({ name: idea.name, kind: "recipe", refId: "my-" + saved.key }, idea.order),
    cooked: idea.cooked, ...(idea.day ? { day: idea.day } : {}), ...(idea.week ? { week: idea.week } : {}),
  });
  closeSheet();
  showToast(`Saved "${idea.name}" to your recipes`);
}

function openIdeaView(idea) {
  openSheet("idea", idea.name, () => {
    const body = sheetBody();
    if (idea.blurb) body.appendChild(dwEl("p", "iv-blurb", idea.blurb));
    if (idea.time)  body.appendChild(dwEl("div", "iv-meta", `\u23F1 ${idea.time}`));
    body.appendChild(dwEl("div", "rx-h", "Ingredients"));
    const ul = dwEl("ul", "iv-list");
    idea.ingredients.forEach(t => ul.appendChild(dwEl("li", "", t)));
    body.appendChild(ul);
    body.appendChild(dwEl("div", "rx-h", "Steps"));
    const ol = dwEl("ol", "iv-list iv-steps");
    idea.steps.forEach(t => ol.appendChild(dwEl("li", "", t)));
    body.appendChild(ol);
    const save = dwEl("button", "dw-btn big", "📖 Save to my recipes");
    save.onclick = () => dwBusy(save, "Saving\u2026", () => saveIdeaAsRecipe(idea));
    body.appendChild(save);
  });
}

// ── The ideas card on the Meals tab ──────────────────────────────
// "This week", "Next week" or the dates, for the Monday the ideas were planned for.
function ideasWeekLabel(monday) {
  const off = [0, 1].find(o => weekDates(o)[0] === monday);
  if (off !== undefined) return `${WEEK_LABELS[off].toLowerCase()} \u00b7 ${dwWeekRange(off)}`;
  const d = new Date(monday + "T00:00:00");
  return "week of " + d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function renderIdeas() {
  const area = document.getElementById("ideas-area");
  if (!area) return;
  area.innerHTML = "";
  const card = dwEl("div", "ideas-card");

  const head = dwEl("div", "ideas-head");
  const forWeek = (dinnerIdeas.find(i => i.week) || {}).week;
  const weekLabel = forWeek && ideasWeekLabel(forWeek);
  const title = dwEl("div", "ideas-title", "✨ Dinner ideas");
  if (weekLabel) title.appendChild(dwEl("span", "ideas-week", weekLabel));
  head.appendChild(title);
  const plan = dwEl("button", "dw-btn small", dinnerIdeas.length ? "Plan a new week" : "Plan my week");
  plan.onclick = openWizard;
  head.appendChild(plan);
  card.appendChild(head);

  if (!dinnerIdeas.length) {
    card.appendChild(dwEl("p", "dw-note", "Answer a few questions and get a list of dinners for the week. No days to commit to."));
  }

  dinnerIdeas.forEach(idea => {
    const row = dwEl("div", "idea-row" + (idea.cooked ? " cooked" : ""));
    const circle = dwEl("button", "idea-circle", idea.cooked ? "✓" : "");
    circle.title = idea.cooked ? "Not cooked yet" : "We cooked it";
    circle.onclick = () => update(ref(db, `dinnerIdeas/${idea.key}`), { cooked: !idea.cooked });

    const main = dwEl("div", "idea-main");
    const recipe = idea.kind === "recipe" ? recipeById(idea.refId) : null;
    const nm = dwEl("div", "idea-name", idea.name);
    if (recipe) { nm.classList.add("link"); nm.onclick = () => openRecipe(recipe); }
    if (idea.kind === "idea" && idea.ingredients.length) { nm.classList.add("link"); nm.onclick = () => openIdeaView(idea); }
    main.appendChild(nm);
    const tags = [];
    if (idea.kind === "recipe") tags.push("recipe");
    if (idea.kind === "goto") tags.push("go-to");
    if (idea.kind === "idea") tags.push("✨ new idea" + (idea.time ? ` \u00b7 ${idea.time}` : ""));
    const planned = idea.day && ((mealPlanData.weekly || {})[idea.day] || {}).dinner;
    if (planned && dwKey(planned) === dwKey(idea.name)) {
      tags.push("📅 " + new Date(idea.day + "T00:00:00").toLocaleDateString("en-US", { weekday: "short" }));
    }
    if (tags.length) main.appendChild(dwEl("div", "idea-sub", tags.join(" \u00b7 ")));

    const cal = dwEl("button", "idea-act", "📅"); cal.title = "Put it on a night";
    cal.onclick = () => openDayPicker(idea);
    const swap = dwEl("button", "idea-act", "🔄"); swap.title = "Swap for something else";
    swap.onclick = () => dwBusy(swap, "\u2026", async () => {
      const others = dinnerIdeas.filter(i => i.key !== idea.key);
      let next = null;
      if (idea.kind === "idea") { dwPass(idea.name); next = (await dwFetchIdeas(dw.opts, 1, others))[0] || null; }
      if (!next) next = dwNext(dw.opts, others, idea);
      if (!next) { showToast("No other ideas to swap in"); return; }
      await set(ref(db, `dinnerIdeas/${idea.key}`), { ...ideaRecord(next, idea.order), ...(idea.week ? { week: idea.week } : {}) });
    });
    const del = dwEl("button", "idea-act", "✕"); del.title = "Remove";
    del.onclick = () => remove(ref(db, `dinnerIdeas/${idea.key}`));
    row.append(circle, main, cal, swap, del);
    card.appendChild(row);
  });

  const foot = dwEl("div", "ideas-foot");
  if (dinnerIdeas.length) {
    const more = dwEl("button", "dw-btn ghost small", "+ One more");
    more.onclick = async () => {
      const next = dwNext(dw.opts, dinnerIdeas, null);
      if (!next) { showToast("No more ideas to add"); return; }
      await addIdea(next, Math.max(-1, ...dinnerIdeas.map(i => i.order)) + 1);
    };
    const fresh = dwEl("button", "dw-btn ghost small", "✨ A new idea");
    fresh.onclick = () => dwBusy(fresh, "Thinking\u2026", async () => {
      const got = (await dwFetchIdeas(dw.opts, 1, dinnerIdeas))[0];
      if (got) await addIdea(got, Math.max(-1, ...dinnerIdeas.map(i => i.order)) + 1);
    });
    const shop = dwEl("button", "dw-btn ghost small", "🛒 What do we need?");
    shop.onclick = openShopCheck;
    foot.append(more, fresh, shop);
  }
  const gt = dwEl("button", "dw-btn ghost small", `Go-to meals (${gotos.length})`);
  gt.onclick = openGotoSheet;
  foot.appendChild(gt);
  card.appendChild(foot);
  area.appendChild(card);
}

// ── Put an idea on a night ───────────────────────────────────────
const dinnerOn = ds => ((mealPlanData.weekly || {})[ds] || {}).dinner || "";

// Plans the idea's dinner on a night. If it was already on another night (and
// that night still shows this dinner), that night is cleared first.
async function dwPlaceIdea(idea, ds) {
  if (idea.day && idea.day !== ds && dwKey(dinnerOn(idea.day)) === dwKey(idea.name)) {
    await clearMeal("weekly", idea.day, "dinner");
  }
  await planMeal("weekly", ds, "dinner", idea.name, idea.kind === "recipe" ? idea.refId : undefined);
  await update(ref(db, `dinnerIdeas/${idea.key}`), { day: ds });
}

// A night this idea is on right now (the plan still shows it), or "".
const dwIdeaDay = idea => idea.day && dwKey(dinnerOn(idea.day)) === dwKey(idea.name) ? idea.day : "";

// Drops each unplaced idea onto the next free night of the week, skipping
// nights that have passed. Returns how many couldn't fit.
async function dwFillNights(week) {
  const today = localDateStr(new Date());
  const free = weekDates(week).filter(ds => ds >= today && !dinnerOn(ds));
  const todo = dinnerIdeas.filter(i => !i.cooked && !dwIdeaDay(i));
  let n = 0;
  for (const idea of todo) {
    if (n >= free.length) break;
    await dwPlaceIdea(idea, free[n++]);
  }
  return todo.length - n;
}

// The last step of the wizard: each dinner with the nights of the planned week.
function renderNightPicker(body) {
  const dates = weekDates(dw.opts.week);
  body.appendChild(dwEl("div", "rx-h", "Put them on nights (optional)"));
  body.appendChild(dwEl("p", "dw-note", "Tap a night to put a dinner on the Meal Plan. You can change it any time."));
  dinnerIdeas.forEach(idea => {
    const wrap = dwEl("div", "dw-night");
    wrap.appendChild(dwEl("div", "dw-night-name", idea.name));
    const row = dwEl("div", "ma-dayrow");
    const mine = dwIdeaDay(idea);
    dates.forEach(ds => {
      const d = new Date(ds + "T00:00:00");
      const taken = dinnerOn(ds);
      const isMine = ds === mine;
      const b = dwEl("button", "ma-day" + (isToday(d) ? " today" : "") + (isMine ? " dw-dayon" : taken ? " current" : ""),
        d.toLocaleDateString("en-US", { weekday: "short" }));
      b.onclick = async () => {
        if (isMine) return;
        if (taken) { showToast(`${displayDate(d)} already has "${taken}"`); return; }
        await dwPlaceIdea(idea, ds);
        renderWizard();
      };
      row.appendChild(b);
    });
    wrap.appendChild(row);
    body.appendChild(wrap);
  });
  const fill = dwEl("button", "dw-btn ghost", "✨ Fill in the nights for me");
  fill.onclick = () => dwBusy(fill, "Planning\u2026", async () => {
    const left = await dwFillNights(dw.opts.week);
    if (left) showToast(`${left} dinner${left === 1 ? "" : "s"} didn't fit \u2014 no free nights left`);
    renderWizard();
  });
  body.appendChild(fill);
}

function openDayPicker(idea) {
  openSheet("day", "Put it on a night", () => {
    const body = sheetBody();
    body.appendChild(dwEl("div", "ma-meal", idea.name));
    // The week these ideas were planned for comes first.
    const order = idea.week && idea.week === weekDates(1)[0] ? [1, 0] : [0, 1];
    order.forEach(off => {
      body.appendChild(dwEl("div", "rx-planhead", `${WEEK_LABELS[off]} (${dwWeekRange(off)}) \u2014 dinner`));
      const row = dwEl("div", "ma-dayrow");
      weekDates(off).forEach(ds => {
        const d = new Date(ds + "T00:00:00");
        const taken = ((mealPlanData.weekly || {})[ds] || {}).dinner;
        const b = dwEl("button", "ma-day" + (isToday(d) ? " today" : "") + (taken ? " current" : ""),
          d.toLocaleDateString("en-US", { weekday: "short" }));
        if (taken) {
          b.title = `Already planned: ${taken}`;
          b.onclick = () => showToast(`${displayDate(d)} already has "${taken}"`);
        } else {
          b.onclick = async () => {
            await dwPlaceIdea(idea, ds);
            closeSheet();
            showToast(`Planned for ${displayDate(d)}`);
          };
        }
        row.appendChild(b);
      });
      body.appendChild(row);
    });
    body.appendChild(dwEl("p", "dw-note", "Nights that already have a dinner are grayed out."));
  });
}

// ── "Do we already have it?" shopping check ──────────────────────
// Nothing is remembered about what's in the house. Every ingredient starts as
// "need it"; pantry staples (salt, oil, spices, flour...) and anything the
// freezer already covers start as "have it". Tap a row to flip it, then add
// the rest to the grocery list in one go.
const SHOP_STAPLES = /\b(salt|pepper|olive oil|vegetable oil|canola oil|cooking oil|avocado oil|sesame oil|oil|cooking spray|nonstick spray|water|flour|sugar|baking soda|baking powder|garlic powder|onion powder|paprika|cumin|chili powder|oregano|thyme|cinnamon|italian seasoning|vanilla|cornstarch)\b/i;

function isStaple(line) {
  const t = line.toLowerCase()
    .replace(/\b(bell|red|green|yellow|jalape\w*|poblano|chili|cayenne|sweet|banana)\s+peppers?\b/g, "")
    .replace(/pepper jack|water chestnuts?|peppercorns?/g, "");
  return SHOP_STAPLES.test(t);
}

// A line like "2 lb chicken thighs" is covered when the freezer holds that cut.
function freezerCovers(line) {
  if (!family.features.freezer) return null;
  const norm = fzNormalize(line), words = new Set(fzWords(line));
  return freezerItems.find(i => {
    const protein = fzCategory(i.category).protein;
    if (i.qty <= 0 || !protein) return false;
    const needs = fzItemNeeds(i.name);
    return needs.length > 0 && needs.every(options =>
      options.some(t => FZ_MODIFIERS.has(t) ? new RegExp(`\\b${t}\\s+${protein}`).test(norm) : words.has(t)));
  }) || null;
}

const shop = { store: "shopping", rows: [], showStaples: false };

function shopCollect() {
  const rows = new Map();
  dinnerIdeas.filter(i => !i.cooked).forEach(idea => {
    let lines = [];
    if (idea.kind === "recipe")    { const r = recipeById(idea.refId); if (r) lines = r.ingredients || []; }
    else if (idea.kind === "goto") { const g = gotos.find(x => x.key === idea.refId); if (g) lines = g.items; }
    else if (idea.kind === "idea") lines = idea.ingredients;
    lines.forEach(raw => {
      const text = String(raw).trim();
      if (!text || RX_SUBHEADS.includes(text.toLowerCase())) return;
      const k = text.toLowerCase();
      const row = rows.get(k) || { text, meals: [], staple: isStaple(text), freezer: freezerCovers(text) };
      if (!row.meals.includes(idea.name)) row.meals.push(idea.name);
      rows.set(k, row);
    });
  });
  return [...rows.values()].map(r => ({ ...r, have: r.staple || !!r.freezer }));
}

function openShopCheck() {
  if (!dinnerIdeas.some(i => !i.cooked)) { showToast("Plan some dinners first"); return; }
  shop.rows = shopCollect(); shop.showStaples = false;
  openSheet("shop", "What do we need?", renderShopCheck);
}

function renderShopCheck() {
  const body = sheetBody();
  const visible = shop.rows.filter(r => shop.showStaples || !r.staple);
  const hidden  = shop.rows.length - visible.length;

  body.appendChild(dwEl("p", "dw-note", "Tap anything you already have. The rest goes on your grocery list."));
  if (!visible.length) {
    body.appendChild(dwEl("p", "dw-note", "Your picks don't list any ingredients yet \u2014 add shopping items to go-to meals with \u270F\uFE0F."));
  }
  visible.forEach(r => {
    const row = dwEl("div", "shop-row" + (r.have ? " have" : ""));
    row.appendChild(dwEl("span", "shop-box", r.have ? "✓" : ""));
    const main = dwEl("div", "shop-main");
    main.appendChild(dwEl("div", "shop-text", r.text));
    const sub = [r.freezer ? "🧊 in your freezer" : "", r.staple ? "pantry staple" : "",
      r.meals.length ? "for " + r.meals.join(", ") : ""].filter(Boolean).join(" \u00b7 ");
    if (sub) main.appendChild(dwEl("div", "shop-sub", sub));
    row.appendChild(main);
    row.onclick = () => { r.have = !r.have; renderShopCheck(); };
    body.appendChild(row);
  });

  if (hidden) {
    const t = dwEl("button", "dw-link", `${hidden} pantry staple${hidden === 1 ? "" : "s"} hidden \u00b7 show`);
    t.onclick = () => { shop.showStaples = true; renderShopCheck(); };
    body.appendChild(t);
  }

  body.appendChild(dwEl("div", "rx-h", "Add to"));
  const stores = dwEl("div", "rx-stores");
  STORES.forEach(s => {
    const b = dwEl("button", "rx-store" + (shop.store === s.id ? " on" : ""), `${s.emoji} ${s.name}`);
    if (shop.store === s.id) { b.style.background = s.color; b.style.borderColor = s.color; }
    b.onclick = () => { shop.store = s.id; renderShopCheck(); };
    stores.appendChild(b);
  });
  body.appendChild(stores);

  const need = visible.filter(r => !r.have);
  const add = dwEl("button", "dw-btn big", need.length ? `Add ${need.length} item${need.length === 1 ? "" : "s"} to the list` : "Nothing to add");
  add.disabled = !need.length;
  add.onclick = async () => {
    const have = new Set(getItems(shop.store).map(i => i.text.toLowerCase()));
    const fresh = need.map(r => r.text).filter(t => { const k = t.toLowerCase(); if (have.has(k)) return false; have.add(k); return true; });
    await Promise.all(fresh.map(t => push(ref(db, `lists/${shop.store}`), { text: t })));
    closeSheet();
    const store = STORES.find(s => s.id === shop.store);
    showToast(fresh.length ? `Added ${fresh.length} item${fresh.length === 1 ? "" : "s"} to ${store.name}` : "Those are already on the list");
  };
  body.appendChild(add);
}
