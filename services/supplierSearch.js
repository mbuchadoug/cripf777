// services/supplierSearch.js

import SupplierProfile from "../models/supplierProfile.js";
import { sendText, sendList, sendButtons } from "./metaSender.js";
import { SUPPLIER_CITIES } from "./supplierPlans.js";
import { ruleIntent, getSearchIntent, aiInterpret, aiEnabled, intentBonus } from "./searchBrain.js";

// WhatsApp list row titles must be <= 24 characters or Meta rejects the whole
// list (several category labels are longer, e.g. "Air Conditioning & Refrigeration").
function _zqT24(t = "") {
  const s = String(t || "");
  if (s.length <= 24) return s;
  let out = "";
  for (const ch of s) { if ((out + ch).length > 23) break; out += ch; }
  return out.trimEnd() + "…";
}


export async function startSupplierSearch(from, biz, saveBiz) {
 biz.sessionState = "supplier_search_category";
biz.sessionData = {
  supplierSearch: {}
};

// hard reset any stale buyer order/search paging state
delete biz.sessionData.orderSupplierId;
delete biz.sessionData.orderCart;
delete biz.sessionData.orderItems;
delete biz.sessionData.orderProduct;
delete biz.sessionData.orderQuantity;
delete biz.sessionData.orderIsService;
delete biz.sessionData.orderBrowseMode;
delete biz.sessionData.orderCataloguePage;
delete biz.sessionData.orderCatalogueSearch;
delete biz.sessionData.searchResults;
delete biz.sessionData.searchPage;

await saveBiz(biz);

  const { SUPPLIER_CATEGORIES } = await import("./supplierPlans.js");

   return sendList(from, "🔍 What are you looking for?", [
    ...SUPPLIER_CATEGORIES.map(c => ({
      id: `sup_search_cat_${c.id}`,
      title: _zqT24(c.label)
    })),
    { id: "sup_search_all", title: "🔍 Search by product or service name" }
  ]);
}

// ── Synonym/alias map: Maps what buyers TYPE → what suppliers LIST ────────────
const SEARCH_SYNONYMS = {
  // ── GROCERIES & FOOD ─────────────────────────────────────────────────────
  "food": ["groceries", "grocery", "cooking oil", "mealie meal", "rice", "bread", "flour", "sugar", "sadza"],
  "groceries": ["grocery", "supermarket", "food", "provisions", "cooking oil", "mealie meal", "rice", "bread", "flour", "sugar"],
  "grocery": ["groceries", "food", "provisions", "cooking oil", "mealie meal", "rice", "bread", "flour", "sugar"],
  "mealie meal": ["sadza", "roller meal", "maize meal", "flour", "grain", "groceries"],
  "sadza": ["mealie meal", "roller meal", "maize meal", "grain", "groceries"],
  "cooking oil": ["oil", "sunflower oil", "vegetable oil", "groceries", "food"],
  "oil": ["cooking oil", "sunflower oil", "vegetable oil", "lubricant", "engine oil"],
  "bread": ["loaf", "buns", "bakery", "groceries", "food"],
  "rice": ["basmati", "white rice", "groceries", "grain", "food"],
  "flour": ["wheat flour", "self raising flour", "groceries", "baking", "food"],
  "sugar": ["white sugar", "brown sugar", "groceries", "sweetener", "food"],
  "chicken": ["poultry", "broiler", "frozen chicken", "meat", "groceries", "food"],
  "beef": ["steak", "mince", "meat", "nyama", "groceries", "food"],
  "fish": ["bream", "kapenta", "seafood", "groceries", "food"],
  "vegetables": ["veggies", "tomatoes", "onions", "cabbage", "spinach", "potatoes", "carrots", "groceries", "fresh produce"],
  "fruit": ["apples", "bananas", "oranges", "mangoes", "avocado", "fresh produce", "groceries"],
  "drinks": ["juice", "soft drinks", "water", "beverages", "cooldrink", "soda", "groceries"],
  "water": ["drinking water", "mineral water", "bottled water", "drinks", "groceries"],
  "milk": ["dairy", "fresh milk", "long life milk", "groceries", "food"],
  "eggs": ["poultry", "groceries", "food", "dairy"],
  "provisions": ["groceries", "food", "supplies", "household"],

  // ── CAR PARTS & SUPPLIES ──────────────────────────────────────────────────
  "car parts": ["auto parts", "spare parts", "spares", "vehicle parts", "car accessories", "car supplies", "mechanical parts"],
  "spares": ["car parts", "spare parts", "auto parts", "vehicle parts", "car accessories", "car supplies"],
  "spare parts": ["spares", "car parts", "auto parts", "vehicle parts", "mechanical parts", "car supplies"],
  "auto parts": ["car parts", "spare parts", "spares", "vehicle parts", "car accessories"],
  "tyres": ["tires", "wheels", "rims", "car supplies", "car parts", "spares"],
  "tires": ["tyres", "wheels", "rims", "car supplies", "car parts"],
  "battery": ["car battery", "batteries", "car parts", "spares", "electrical"],
  "engine oil": ["oil", "lubricant", "motor oil", "car supplies", "car parts"],
  "brake pads": ["brakes", "car parts", "spares", "auto parts"],
  "filters": ["oil filter", "air filter", "car parts", "spares", "auto parts"],

  // ── CLOTHING & SHOES ──────────────────────────────────────────────────────
  "clothes": ["clothing", "fashion", "garments", "wear", "shirts", "trousers", "dresses", "jeans", "t-shirts", "suits", "uniforms", "shoes"],
  "clothing": ["clothes", "fashion", "garments", "wear", "shirts", "trousers", "dresses", "jeans", "t-shirts", "suits"],
  "shoes": ["sneakers", "boots", "heels", "sandals", "footwear", "clothing", "fashion"],
  "sneakers": ["shoes", "trainers", "sports shoes", "footwear", "clothing"],
  "school uniforms": ["uniforms", "school clothes", "clothing", "school wear", "school supplies"],
  "uniforms": ["school uniforms", "work uniforms", "clothing", "corporate wear"],
  "dresses": ["clothing", "fashion", "women wear", "ladies wear", "clothes"],
  "suits": ["formal wear", "clothing", "men wear", "corporate wear", "fashion"],
  "second hand": ["salaula", "used clothes", "secondhand", "thrift", "clothing"],
  "salaula": ["second hand", "used clothes", "secondhand", "thrift", "clothing"],

  // ── HARDWARE & BUILDING ───────────────────────────────────────────────────
  "hardware": ["building materials", "construction materials", "cement", "sand", "bricks", "steel", "iron sheets", "timber", "paint", "tools"],
  "cement": ["concrete", "building materials", "hardware", "construction", "portland cement"],
  "sand": ["river sand", "building sand", "plaster sand", "hardware", "building materials", "construction"],
  "river sand": ["sand", "building sand", "hardware", "building materials"],
  "bricks": ["building bricks", "face bricks", "hardware", "building materials", "construction"],
  "iron sheets": ["roofing sheets", "roof sheets", "corrugated iron", "hardware", "building materials", "roofing"],
  "roofing": ["iron sheets", "roof sheets", "roofing sheets", "tiles", "hardware", "building materials"],
  "timber": ["wood", "planks", "lumber", "hardware", "building materials", "furniture"],
  "wood": ["timber", "planks", "lumber", "hardwood", "furniture", "hardware"],
  "nails": ["screws", "bolts", "hardware", "fasteners", "building materials"],
  "steel": ["steel bars", "rebar", "metal", "hardware", "building materials", "construction"],
  "pipes": ["plumbing pipes", "pvc pipes", "hardware", "plumbing", "building materials"],
  "tiles": ["floor tiles", "wall tiles", "ceramic tiles", "hardware", "building materials", "roofing"],
  "paint": ["emulsion", "gloss paint", "hardware", "painting", "building materials"],
  "tools": ["power tools", "hand tools", "drill", "hardware", "building materials"],
  "building materials": ["hardware", "cement", "sand", "bricks", "steel", "iron sheets", "timber", "construction materials"],

  // ── AGRICULTURE & FARMING ─────────────────────────────────────────────────
  "farming": ["agriculture", "seeds", "fertilizer", "chemicals", "pesticides", "livestock", "crops", "maize", "soya"],
  "agriculture": ["farming", "seeds", "fertilizer", "chemicals", "pesticides", "livestock", "crops"],
  "seeds": ["maize seed", "vegetable seeds", "soya seed", "farming", "agriculture"],
  "fertilizer": ["fertiliser", "compound D", "ammonium nitrate", "farming", "agriculture"],
  "pesticides": ["chemicals", "herbicides", "insecticides", "farming", "agriculture"],
  "maize": ["corn", "grain", "farming", "agriculture", "groceries"],
  "soya": ["soya beans", "farming", "agriculture", "grain"],
  "day old chicks": ["poultry", "chicks", "broilers", "farming", "agriculture", "livestock"],
  "livestock": ["cattle", "goats", "pigs", "chickens", "poultry", "farming", "agriculture"],

  // ── ELECTRONICS ───────────────────────────────────────────────────────────
  "electronics": ["phones", "laptops", "computers", "tv", "television", "appliances", "gadgets", "solar", "inverter"],
  "phone": ["smartphones", "mobile phones", "cell phones", "electronics", "gadgets"],
  "phones": ["smartphones", "mobile phones", "cell phones", "electronics", "gadgets"],
  "laptop": ["laptops", "computers", "notebooks", "electronics", "gadgets"],
  "laptops": ["laptop", "computers", "notebooks", "electronics", "gadgets"],
  "tv": ["television", "smart tv", "flat screen", "electronics", "appliances"],
  "television": ["tv", "smart tv", "flat screen", "electronics", "appliances"],
  "solar": ["solar panels", "solar system", "inverter", "batteries", "electronics", "energy"],
  "inverter": ["solar", "ups", "power backup", "electronics", "energy"],
 "appliances": ["fridge", "stove", "microwave", "washing machine", "home appliances", "household appliances", "kitchen appliances"],
  "fridge": ["refrigerator", "freezer", "appliances", "fridge freezer"],
  "stove": ["cooker", "gas stove", "electric stove", "appliances"],
  "microwave": ["oven", "microwave oven", "appliances"],
  "washing machine": ["washer", "dryer", "laundry", "appliances"],
  "blender": ["juicer", "mixer", "kitchen appliances", "appliances"],
  "air conditioner": ["ac", "aircon", "cooling", "fan", "appliances"],
  "geyser": ["water heater", "hot water", "appliances"],

  // ── CROSS-BORDER GOODS ────────────────────────────────────────────────────
  "cross border": ["imports", "foreign goods", "imported goods", "crossborder", "south africa goods", "china goods"],
  "crossborder": ["cross border", "imports", "foreign goods", "imported goods"],
  "imports": ["cross border", "imported goods", "foreign goods", "crossborder"],
  "imported": ["cross border", "imports", "foreign goods", "crossborder"],

  // ── COSMETICS & BEAUTY ────────────────────────────────────────────────────
  "cosmetics": ["beauty products", "skincare", "makeup", "lotion", "cream", "hair products", "perfume"],
  "beauty products": ["cosmetics", "skincare", "makeup", "lotion", "cream", "hair products"],
  "skincare": ["cosmetics", "beauty products", "lotion", "cream", "moisturiser", "sunscreen"],
  "lotion": ["body lotion", "skincare", "cream", "cosmetics", "beauty products"],
  "makeup": ["cosmetics", "foundation", "lipstick", "mascara", "beauty products"],
  "perfume": ["fragrance", "cologne", "cosmetics", "beauty products"],
  "hair products": ["weave", "extensions", "shampoo", "conditioner", "cosmetics", "beauty products", "hair"],
  "weave": ["hair extensions", "hair products", "cosmetics", "beauty products"],

  // ── FURNITURE & HOME ──────────────────────────────────────────────────────
  "furniture": ["sofas", "chairs", "tables", "beds", "wardrobes", "cabinets", "home furniture", "office furniture"],
  "sofas": ["couches", "sofa sets", "furniture", "lounge suite"],
  "couch": ["sofas", "couches", "sofa sets", "furniture", "lounge suite"],
  "beds": ["mattress", "bedroom furniture", "bunk beds", "furniture"],
  "mattress": ["beds", "bedroom furniture", "furniture"],
  "wardrobe": ["wardrobes", "closet", "bedroom furniture", "furniture"],
  "tables": ["dining table", "coffee table", "desk", "furniture"],
  "chairs": ["office chairs", "dining chairs", "furniture"],
  "curtains": ["blinds", "drapes", "home décor", "furniture", "home"],

  // ── PLUMBING ──────────────────────────────────────────────────────────────
  "plumber": ["plumbing", "pipes", "geyser", "geyser installation", "geyser repair", "water pipes", "burst pipe", "tap", "toilet", "drain"],
  "plumbing": ["plumber", "pipes", "geyser", "geyser installation", "geyser repair", "water pipes", "burst pipe", "tap", "toilet", "drain", "sink"],
  "geyser": ["geyser installation", "geyser repair", "water heater", "hot water", "plumbing", "plumber", "thermostat replacement", "element replacement"],
  "geyser installation": ["geyser", "water heater installation", "hot water geyser", "plumbing", "plumber"],
  "geyser repair": ["geyser", "geyser fix", "no hot water", "water heater repair", "plumbing", "plumber"],
  "geyser no hot water": ["geyser repair", "geyser", "hot water", "plumbing", "plumber"],
  "hot water": ["geyser", "geyser repair", "geyser installation", "water heater", "plumbing", "plumber"],
  "thermostat": ["thermostat replacement", "geyser", "plumbing", "plumber"],
  "thermostat replacement": ["geyser", "thermostat", "plumbing", "plumber"],
  "element replacement": ["geyser", "element", "plumbing", "plumber"],
  "burst pipe": ["pipe", "pipes", "plumbing", "plumber", "water leak", "leak"],
  "leak": ["water leak", "burst pipe", "plumbing", "plumber", "roof leak"],
  "tap": ["faucet", "water tap", "plumbing", "plumber"],
  "drain": ["drainage", "blocked drain", "sewage", "plumbing", "plumber"],
  "toilet": ["bathroom", "flush", "plumbing", "plumber", "drain"],
  "borehole": ["drilling", "water", "borehole drilling", "plumbing", "water supply"],

  // ── ELECTRICAL ────────────────────────────────────────────────────────────
  "electrician": ["electrical", "wiring", "power", "lights", "sockets", "DB board", "electrical fault"],
  "electrical": ["electrician", "wiring", "power", "lights", "sockets", "DB board", "electrical repair"],
  "wiring": ["electrical", "electrician", "rewiring", "cable", "power"],
  "lights": ["lighting", "electrical", "electrician", "LED", "bulbs"],
  "generator": ["genset", "power backup", "electrical", "energy"],
  "solar installation": ["solar", "solar panels", "electrical", "electrician", "energy"],

  // ── CONSTRUCTION & BUILDING ───────────────────────────────────────────────
  "construction": ["building", "contractor", "builder", "renovation", "extension", "house building", "walls", "roofing"],
  "builder": ["construction", "contractor", "building", "renovation", "house building"],
  "contractor": ["construction", "builder", "building", "renovation", "house building"],
  "renovation": ["construction", "builder", "contractor", "remodelling", "repair", "home improvement"],
  "plastering": ["plaster", "construction", "builder", "walls", "cement"],

  // ── PAINTING & DÉCOR ──────────────────────────────────────────────────────
  "painter": ["painting", "paint", "walls", "décor", "interior design", "house painting"],
  "painting": ["painter", "paint", "walls", "décor", "house painting", "interior painting"],
  "interior design": ["décor", "painting", "painter", "home improvement", "furniture"],
  "décor": ["decoration", "interior design", "painting", "home décor", "curtains"],

  // ── WELDING & FABRICATION ─────────────────────────────────────────────────
  "welder": ["welding", "fabrication", "gates", "burglar bars", "metal work", "steel work"],
  "welding": ["welder", "fabrication", "gates", "burglar bars", "metal work", "steel work"],
  "gates": ["gate", "welding", "welder", "fabrication", "burglar bars", "metal work"],
  "burglar bars": ["security bars", "welding", "welder", "fabrication", "gates"],
  "fabrication": ["welding", "welder", "metal work", "steel work", "gates"],

  // ── CLEANING SERVICES ─────────────────────────────────────────────────────
  "cleaner": ["cleaning", "house cleaning", "office cleaning", "domestic worker", "maid", "laundry"],
  "cleaning": ["cleaner", "house cleaning", "office cleaning", "domestic worker", "maid", "laundry"],
  "domestic worker": ["maid", "cleaner", "house cleaning", "cleaning", "housekeeper"],
  "maid": ["domestic worker", "cleaner", "house cleaning", "cleaning", "housekeeper"],
  "laundry": ["washing", "dry cleaning", "clothes washing", "cleaning", "cleaner"],
  "pest control": ["fumigation", "termites", "cockroaches", "rats", "cleaning", "exterminator"],
  "fumigation": ["pest control", "termites", "cockroaches", "rats", "exterminator"],

  // ── GARDENING & LANDSCAPING ───────────────────────────────────────────────
  "gardener": ["gardening", "landscaping", "lawn", "grass cutting", "tree cutting", "plants"],
  "gardening": ["gardener", "landscaping", "lawn", "grass cutting", "tree cutting", "plants"],
  "lawn": ["grass cutting", "gardening", "gardener", "landscaping"],
  "tree cutting": ["tree trimming", "gardening", "gardener", "landscaping", "tree removal"],
  "landscaping": ["gardening", "gardener", "lawn", "grass cutting", "plants", "design"],

  // ── TRANSPORT & LOGISTICS ─────────────────────────────────────────────────
  "transport": ["delivery", "courier", "car hire", "taxi", "truck hire", "logistics", "moving"],
  "delivery": ["transport", "courier", "logistics", "truck hire", "delivery service"],
  "car hire": ["vehicle hire", "car rental", "transport", "taxi", "vehicle"],
  "taxi": ["car hire", "transport", "cab", "ride", "uber"],
  "truck hire": ["truck", "lorry", "transport", "logistics", "moving", "delivery"],
  "courier": ["delivery", "transport", "logistics", "express delivery", "parcel"],
  "logistics": ["transport", "delivery", "courier", "truck hire", "supply chain"],

  // ── MOVING & REMOVALS ─────────────────────────────────────────────────────
  "moving": ["removals", "relocation", "moving company", "furniture removal", "transport"],
  "removals": ["moving", "relocation", "moving company", "furniture removal", "transport"],
  "relocation": ["moving", "removals", "moving company", "transport"],

  // ── COOKED FOOD & CATERING ────────────────────────────────────────────────
  "catering": ["food", "cooked food", "meals", "event catering", "buffet", "chef"],
  "cooked food": ["catering", "meals", "food delivery", "chef", "restaurant", "takeaway"],
  "meals": ["cooked food", "catering", "food", "takeaway", "lunch", "dinner"],
  "chef": ["catering", "cooking", "food", "cooked food", "meals"],
  "takeaway": ["cooked food", "meals", "food", "fast food", "restaurant", "catering"],
  "lunch": ["meals", "cooked food", "catering", "food", "takeaway"],
  "baking": ["cakes", "bread", "pastries", "cooked food", "catering", "food"],
  "cakes": ["baking", "pastries", "birthday cake", "catering", "cooked food", "food"],
  "birthday cake": ["cakes", "baking", "catering", "cooked food", "food"],

  // ── PRINTING & BRANDING ───────────────────────────────────────────────────
  "printing": ["branding", "flyers", "banners", "t-shirts", "business cards", "stationery", "graphic design"],
  "branding": ["printing", "logo design", "graphic design", "marketing", "flyers", "banners"],
  "flyers": ["printing", "branding", "pamphlets", "marketing", "advertising"],
  "banners": ["printing", "branding", "signage", "advertising", "marketing"],
  "t-shirt printing": ["printing", "branding", "custom t-shirts", "clothing"],
  "business cards": ["printing", "branding", "stationery", "cards"],
  "graphic design": ["design", "printing", "branding", "logo design", "artwork"],
  "logo": ["logo design", "graphic design", "branding", "printing"],
  "signage": ["signs", "banners", "printing", "branding", "advertising"],

  // ── BEAUTY & HAIR ─────────────────────────────────────────────────────────
  "hairdresser": ["hair", "hairdressing", "salon", "beauty", "braiding", "weave", "relaxer"],
  "hair": ["hairdresser", "hairdressing", "salon", "beauty", "braiding", "weave", "relaxer", "barber"],
  "salon": ["beauty", "hair", "hairdresser", "nails", "makeup", "spa"],
  "braiding": ["hair", "hairdresser", "salon", "beauty", "cornrows", "dreadlocks"],
  "barber": ["haircut", "shaving", "barbershop", "hair", "beauty"],
  "nails": ["nail technician", "manicure", "pedicure", "beauty", "salon"],
  "makeup artist": ["makeup", "beauty", "salon", "cosmetics", "photography"],
  "spa": ["massage", "beauty", "salon", "relaxation", "wellness"],
  "massage": ["spa", "massage therapist", "beauty", "wellness", "relaxation"],

  // ── PHOTOGRAPHY & VIDEOGRAPHY ─────────────────────────────────────────────
  "photographer": ["photography", "photos", "pictures", "videography", "video", "wedding photography", "events"],
  "photography": ["photographer", "photos", "pictures", "videography", "video", "events", "wedding"],
  "videography": ["videographer", "video", "photography", "photographer", "events", "wedding"],
  "wedding photography": ["photographer", "photography", "wedding", "videography", "events"],
  "events": ["photography", "photographer", "catering", "videography", "DJ", "sound"],
  "dj": ["music", "events", "sound system", "entertainment", "party"],
  "sound system": ["DJ", "music", "events", "entertainment", "sound hire"],

  // ── TUTORING & TEACHING ───────────────────────────────────────────────────
  "teacher": ["tutor", "tutoring", "teaching", "lesson", "lessons", "maths", "science", "english", "education", "school"],
  "private teacher": ["tutor", "tutoring", "teaching", "lesson", "lessons", "home tuition", "education"],
  "home tuition": ["teacher", "tutor", "tutoring", "private teacher", "lesson", "lessons"],
  "tour": ["safari", "tourism", "tours", "game drive", "lodge", "travel", "sightseeing"],
  "safari": ["tour", "game drive", "wildlife", "lodge", "bush camp", "nature", "tourism"],
  "lodge": ["safari", "accommodation", "hotel", "camp", "bush lodge", "tourism", "game lodge"],
  "tourism": ["tour", "safari", "lodge", "hotel", "guesthouse", "travel agent", "adventure", "victoria falls"],
  "victoria falls": ["tours", "tourism", "safari", "adventure", "activities", "bungee", "rafting"],
  "game drive": ["safari", "tour", "wildlife", "lodge", "nature", "game park"],
  "travel agent": ["tours", "tourism", "packages", "flights", "accommodation", "holidays"],
  "guesthouse": ["hotel", "lodge", "accommodation", "airbnb", "self catering", "bed and breakfast"],
  "hotel": ["guesthouse", "lodge", "accommodation", "airbnb", "self catering"],
  "accommodation": ["hotel", "guesthouse", "lodge", "airbnb", "self catering", "bed and breakfast"],
  "tutor": ["teacher", "tutoring", "teaching", "lesson", "lessons", "education", "school", "maths", "science", "english"],
  "tutoring": ["tutor", "teacher", "teaching", "lesson", "lessons", "education", "school", "maths", "science", "english"],
  "lessons": ["tutoring", "tutor", "teacher", "teaching", "education", "school"],
  "maths tutor": ["maths", "mathematics", "tutoring", "tutor", "teacher", "lessons"],
  "maths": ["mathematics", "math", "tutoring", "tutor", "teacher", "lessons", "science"],
  "mathematics": ["maths", "math", "tutoring", "tutor", "teacher", "lessons"],
  "science": ["physics", "chemistry", "biology", "tutoring", "tutor", "teacher", "lessons"],
  "physics": ["science", "tutoring", "tutor", "teacher", "lessons", "maths"],
  "chemistry": ["science", "tutoring", "tutor", "teacher", "lessons"],
  "biology": ["science", "life science", "tutoring", "tutor", "teacher", "lessons"],
  "english": ["language", "tutoring", "tutor", "teacher", "lessons", "literature"],
  "a level": ["alevel", "sixth form", "tutoring", "tutor", "teacher", "lessons", "education"],
  "o level": ["olevel", "tutoring", "tutor", "teacher", "lessons", "education", "school"],
  "education": ["tutoring", "tutor", "teacher", "lessons", "school"],

  // ── IT & TECH SUPPORT ─────────────────────────────────────────────────────
  "it support": ["computer repair", "tech support", "laptop repair", "software", "networking", "it"],
  "computer repair": ["laptop repair", "it support", "tech support", "it", "electronics"],
  "laptop repair": ["computer repair", "it support", "tech support", "it", "electronics"],
  "tech support": ["it support", "computer repair", "laptop repair", "it", "software"],
  "software": ["it support", "tech support", "programming", "app development", "it"],
  "website": ["web design", "web development", "it support", "software", "it"],
  "web design": ["website", "web development", "it support", "software", "graphic design"],
  "networking": ["network", "wifi", "it support", "tech support", "it"],
  "cctv": ["security cameras", "security", "it support", "surveillance", "cameras"],

  // ── SECURITY SERVICES ─────────────────────────────────────────────────────
  "security": ["security guard", "guard", "security company", "alarm", "cctv", "surveillance"],
  "security guard": ["guard", "security", "security company", "watchman"],
  "alarm": ["alarm system", "security", "security company", "cctv", "surveillance"],

  // ── OTHER / GENERAL ───────────────────────────────────────────────────────
  "repair": ["fix", "maintenance", "service", "technician"],
  "technician": ["repair", "service", "maintenance", "it support", "electrician", "plumber"],
  "fix": ["repair", "maintenance", "service"],
  "hire": ["rent", "rental", "car hire", "truck hire", "equipment hire"],
  "rent": ["hire", "rental", "car hire", "equipment hire"],
  "mechanic": ["car repair", "vehicle", "auto", "garage", "car service"],
  "carpenter": ["woodwork", "furniture", "carpentry", "timber", "doors"],
  "tailor": ["sewing", "clothing", "alterations", "dressmaker", "fashion"],
  "driver": ["transport", "car hire", "delivery", "taxi", "chauffeur"],

  // ── MEDICAL & DENTAL ──────────────────────────────────────────────────────
  "dentist": ["dental", "teeth", "teeth cleaning", "dental clinic", "check-ups", "fillings", "root canal", "oral health", "medical_health"],
  "dental": ["dentist", "teeth", "teeth cleaning", "dental clinic", "check-ups", "fillings", "root canal", "oral health", "medical_health"],
  "teeth cleaning": ["dental", "dentist", "oral health", "dental clinic", "medical_health"],
  "teeth": ["dental", "dentist", "teeth cleaning", "oral health", "medical_health"],
  "doctor": ["clinic", "medical", "health", "gp", "general practitioner", "medical_health"],
  "clinic": ["doctor", "medical", "health", "hospital", "medical_health"],
  "medical": ["doctor", "clinic", "health", "hospital", "medical_health", "pharmacy"],
  "pharmacy": ["chemist", "medicine", "drugs", "medical", "health", "medical_health"],
};

// ── Expand a search term using the synonym map ───────────────────────────────
// Returns original term + up to 6 synonyms to keep MongoDB $or manageable
// ── Light word stemmer for flexible matching ─────────────────────────────────
// "electricals" → [electricals, electrical, electric]
// "plumber"     → [plumber, plumb]
// "welding"     → [welding, weld]
// "tyres"       → [tyres, tyre]
// Deterministic suffix stripping - no dictionaries, no surprises. Used so a
// search for "electricals" matches sellers named "Electric City", products
// like "electrical fittings", and services like "electrician call-out".
export function stemVariants(word = "") {
  const w = String(word || "").toLowerCase().trim();
  if (!w || w.length < 3) return w ? [w] : [];
  const out = new Set([w]);
  if (w.endsWith("es") && w.length > 4) out.add(w.slice(0, -2));
  if (w.endsWith("s")  && w.length > 3) out.add(w.slice(0, -1));
  for (const v of [...out]) {
    if (v.endsWith("al")  && v.length > 6) out.add(v.slice(0, -2)); // electrical → electric
    if (v.endsWith("ing") && v.length > 6) out.add(v.slice(0, -3)); // welding → weld
    if (v.endsWith("ian") && v.length > 6) out.add(v.slice(0, -3)); // electrician → electric
    if (v.endsWith("er")  && v.length > 5) out.add(v.slice(0, -2)); // plumber → plumb
  }
  return [...out].filter(v => v.length >= 3).slice(0, 6);
}

// True when two words share a stem or one starts with the other's stem (>=4 chars)
function _stemsMatch(a = "", b = "") {
  const A = stemVariants(a), B = stemVariants(b);
  for (const x of A) for (const y of B) {
    if (x === y) return true;
    // Prefix rule needs >= 5 chars: "electr..." style stems still match, but
    // accidental pairs like "pain" ↔ "paint" don't. True suffix families
    // (brakes↔brake, tyres↔tyre) already matched by stem equality above.
    if (x.length >= 5 && y.startsWith(x)) return true;
    if (y.length >= 5 && x.startsWith(y)) return true;
  }
  return false;
}

// Bounded Damerau-Levenshtein: distance <= 1 for words >= 5 chars,
// <= 2 for words >= 8 chars. Catches "cemnet"→"cement", "plumer"→"plumber".
// Tight caps stop nonsense like "cement"→"moment" (distance 2 at 6 chars).
function _typoClose(a = "", b = "") {
  a = String(a).toLowerCase(); b = String(b).toLowerCase();
  if (Math.abs(a.length - b.length) > 2) return false;
  const minLen = Math.min(a.length, b.length);
  const cap = minLen >= 8 ? 2 : (minLen >= 5 ? 1 : 0);
  if (!cap) return false;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1); // transposition
      }
    }
  }
  return d[a.length][b.length] <= cap;
}

// Bigram Dice similarity (0..1) - catches typos like "electircals"≈"electrical"
function _bigramSim(a = "", b = "") {
  const g = s => { const r = []; const w = String(s).toLowerCase(); for (let i = 0; i < w.length - 1; i++) r.push(w.slice(i, i + 2)); return r; };
  const A = g(a), B = g(b);
  if (A.length < 2 || B.length < 2) return a === b ? 1 : 0;
  const Bm = new Map();
  for (const x of B) Bm.set(x, (Bm.get(x) || 0) + 1);
  let hits = 0;
  for (const x of A) { const c = Bm.get(x) || 0; if (c > 0) { hits++; Bm.set(x, c - 1); } }
  return (2 * hits) / (A.length + B.length);
}

export function expandSearchTerms(product) {
  const lower = (product || "").toLowerCase().trim();
  if (!lower) return [];

  // Category ID slugs (e.g. "medical_health") are not text fields in the DB -
  // strip them from synonyms so they don't pollute regex searches
  const isCategorySlug = s => /^[a-z]+_[a-z_]+$/.test(s);

  // Exact match in synonym map
  if (SEARCH_SYNONYMS[lower]) {
    const synonyms = SEARCH_SYNONYMS[lower]
      .filter(s => !isCategorySlug(s))  // drop "medical_health" etc
      .slice(0, 6);
    return [lower, ...synonyms];
  }

  // Stemmed match: "electricals" hits the "electrical" synonym entry,
  // "tyres" hits "tyre", etc - plural/suffix forms get full synonym power
  for (const v of stemVariants(lower)) {
    if (v !== lower && SEARCH_SYNONYMS[v]) {
      const synonyms = SEARCH_SYNONYMS[v]
        .filter(s => !isCategorySlug(s))
        .slice(0, 6);
      return [lower, v, ...synonyms];
    }
  }

  // Partial match: keys that start with OR contain the search term
  const partialMatches = Object.keys(SEARCH_SYNONYMS)
    .filter(key => key.startsWith(lower) || (lower.length >= 4 && key.includes(lower)))
    .slice(0, 3);

  if (partialMatches.length) {
    const extraSynonyms = partialMatches
      .flatMap(k => SEARCH_SYNONYMS[k])
      .filter(s => !isCategorySlug(s))
      .slice(0, 6);
    return [lower, ...partialMatches, ...extraSynonyms];
  }

  return [lower];
}


// ── Helper: infer category slugs from a search term ─────────────────────────
// Lets "geyser installation" match suppliers with categories:["plumbing"] etc.
function _inferCategoriesFromSearch(product, expandedTerms) {
  const SERVICE_TERM_TO_CATEGORY = {
    "plumb": "plumbing", "geyser": "plumbing", "pipe": "plumbing", "drain": "plumbing",
    "tap": "plumbing", "toilet": "plumbing", "borehole": "plumbing", "leak": "plumbing",
    "thermostat": "plumbing", "element replace": "plumbing", "hot water": "plumbing",
    "water heater": "plumbing", "burst": "plumbing", "fitting": "plumbing",
    "electric": "electrical", "wiring": "electrical", "socket": "electrical", "lights": "electrical",
    "generator": "electrical", "solar": "electrical",
    "build": "construction", "construct": "construction", "renovat": "construction",
    "plaster": "construction", "brick": "construction", "roof": "construction",
    "paint": "painting", "painter": "painting",
    "weld": "welding", "gate": "welding", "fabricat": "welding",
    "clean": "cleaning", "maid": "cleaning", "laundry": "cleaning", "pest": "cleaning",
    "garden": "gardening", "lawn": "gardening", "landscap": "gardening",
    "tutor": "education", "teach": "education", "lesson": "education", "maths": "education",
    "hair": "beauty", "salon": "beauty", "nail": "beauty", "makeup": "beauty", "barber": "beauty",
    "photo": "photography", "video": "photography",
    "cater": "catering", "chef": "catering", "cake": "catering",
    "print": "printing", "brand": "printing", "design": "printing",
    "security": "security", "guard": "security",
    "account": "accounting", "tax": "accounting", "audit": "accounting",
    "legal": "legal", "lawyer": "legal", "attorney": "legal",
    "transport": "transport", "deliver": "transport", "courier": "transport", "truck": "transport",
    "it support": "it", "computer repair": "it", "tech": "it",
    "mechanic": "automotive", "panel beat": "automotive", "tyre": "automotive",
    // Vehicle makes / bakkie terms -> car_supplies (the slug car-parts sellers
    // use). Lets a make/car search surface car-category businesses, ranked last.
    "isuzu": "car_supplies", "toyota": "car_supplies", "nissan": "car_supplies",
    "mazda": "car_supplies", "subaru": "car_supplies", "honda": "car_supplies",
    "mercedes": "car_supplies", "volkswagen": "car_supplies", "hyundai": "car_supplies",
    "mitsubishi": "car_supplies", "bakkie": "car_supplies", "hilux": "car_supplies",
    "navara": "car_supplies", "ranger": "car_supplies", "vehicle": "car_supplies",
    "car spares": "car_supplies", "car parts": "car_supplies",
  };
  const cats = new Set();
  const allTerms = [product, ...(expandedTerms || [])];
  for (const term of allTerms) {
    const t = (term || "").toLowerCase();
    for (const [keyword, cat] of Object.entries(SERVICE_TERM_TO_CATEGORY)) {
      if (t.includes(keyword)) cats.add(cat);
    }
  }
  return [...cats];
}


// ─────────────────────────────────────────────────────────────────────────────
// EXPORTED: Score how well a supplier matches a requested product/service term.
// Returns a score 0-100. Higher = stronger match.
//
// Tiers (highest to lowest):
//   50  - exact match in rates.service  (service supplier has this exact rate)
//   45  - exact match in listedProducts / products
//   30  - partial match in rates.service
//   25  - partial match in listedProducts / products
//   15  - match via businessName
//    5  - match only via category tag (broad - lowest confidence)
// ─────────────────────────────────────────────────────────────────────────────
// ── Admin search tags (Categories & Tags page) ──────────────────────────────
// Words the admin attached to a seller ("electrician, wiring, db board").
// A tag hit is a deliberate, curated match, so it scores as a strong match.
//   exact tag 70 · tag contains query / query contains tag 60 ·
//   stem match 50 · direct synonym of the query is a tag 45
export function tagScore(supplier, searchTerm) {
  const tags = (supplier?.searchTags || []).map(t => normalizeProductName(t)).filter(Boolean);
  const q = normalizeProductName(searchTerm || "");
  if (!tags.length || !q) return 0;
  if (tags.includes(q)) return 70;
  if (tags.some(t => (t.length >= 4 && q.includes(t)) || (q.length >= 4 && t.includes(q)))) return 60;
  const qw = (stripGenericSearchWords(q) || q).split(" ").filter(w => w.length > 3);
  if (qw.some(w => tags.some(t => t.split(" ").some(tw => _stemsMatch(w, tw))))) return 50;
  const syn = expandSearchTerms(q).map(normalizeProductName);
  if (syn.some(x => tags.includes(x))) return 45;
  return 0;
}

export function scoreSupplierMatch(supplier, searchTerm) {
  if (!supplier || !searchTerm) return 0;

  // Admin tags first - a curated tag beats loose wording in item names.
  const _tg = tagScore(supplier, searchTerm);
  if (_tg >= 60) return 50;

  const term    = normalizeProductName(searchTerm);
  const terms   = expandSearchTerms(term);           // term + synonyms
  const allTerms = [term, ...terms];

  function _norm(s) { return normalizeProductName(s || ""); }

  // Generic action words ("service","repair"...) must not stem-match, or a
  // plumber's "general repairs" would match a car "...service repair" search.
  const _distinctiveTerm = stripGenericSearchWords(term) || term;
  const _termWords = _distinctiveTerm.split(" ").filter(w => w.length > 3);
  const _stemHit = (textNorm) => {
    if (!textNorm || !_termWords.length) return false;
    const tw = textNorm.split(" ").filter(w => w.length > 3);
    return _termWords.some(qw => tw.some(x => _stemsMatch(qw, x)));
  };

  // ── rates.service (service suppliers) ───────────────────────────────────
  for (const rate of (supplier.rates || [])) {
    const svc = _norm(rate.service);
    if (!svc) continue;
    if (svc === term)           return 50;   // exact
    if (svc.includes(term) || term.includes(svc)) return 30;  // partial
    for (const t of allTerms) {
      if (t && (svc === t || svc.includes(t) || t.includes(svc))) return 28;
    }
    if (_stemHit(svc)) return 24;            // stem: "electricals" ↔ "electrical repairs"
  }

  // ── listedProducts / products ────────────────────────────────────────────
  const listedBlob = _splitServiceBlobPublic(supplier.listedProducts);
  const prodBlob   = _splitServiceBlobPublic(supplier.products);
  const allProds   = [...listedBlob, ...prodBlob];

  for (const p of allProds) {
    const pn = _norm(p);
    if (!pn) continue;
    if (pn === term)                                return 45;  // exact
    if (pn.includes(term) || term.includes(pn))    return 25;  // partial
    for (const t of allTerms) {
      if (t && (pn.includes(t) || t.includes(pn))) return 22;
    }
    if (_stemHit(pn)) return 20;             // stem: "tyres" ↔ "tyre fitting"
  }

  // ── businessName ─────────────────────────────────────────────────────────
  const bname = _norm(supplier.businessName);
  if (bname && (bname.includes(term) || term.includes(bname))) return 15;
  for (const t of allTerms) {
    if (t && bname && bname.includes(t)) return 12;
  }
  if (_stemHit(bname)) return 11;            // stem: "electricals" ↔ "Electric City"

  // ── category tag only (broad match) ──────────────────────────────────────
  const cats = (supplier.categories || []).map(c => (c || "").toLowerCase());
  const inferredCats = _inferCategoriesFromSearch(term, terms);
  if (inferredCats.some(cat => cats.includes(cat))) return 5;

  return 0;
}

// Internal helper exposed for scoreSupplierMatch - splits blob arrays
function _splitServiceBlobPublic(arr) {
  return (arr || []).flatMap(p => {
    if (!p || p === "pending_upload") return [];
    return String(p).split(/[\r\n,]+/).map(s => s.trim()).filter(Boolean);
  });
}

// City match that tolerates stray spaces / case ("harare ", " Harare") and
// escapes regex characters. Sellers saved as "harare " used to be invisible
// to a Harare search and were only shown as "other city" top-ups.
function _cityRx(city) {
  const c = String(city || "").trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^\\s*${c}\\s*$`, "i");
}

export async function runSupplierSearch({ city, category, product, profileType, area, _intent = undefined }) {
  const _stack = new Error().stack.split('').slice(1,4).join(' | ');
  console.log(`[TRACE-RS] runSupplierSearch called: product="${product}" city="${city}" area="${area}" | CALLER: ${_stack}`);
  const query = {
    active: true,
    $and: [
      { $or: [{ suspended: false }, { suspended: { $exists: false } }] },
      { $or: [{ subscriptionStatus: "active" }, { subscriptionStatus: "trial" }] }
    ]
  };

  if (profileType && profileType !== "any") query.profileType = profileType;   // "any" = mixed categories
  if (city) query["location.city"] = _cityRx(city);
  if (category) query.categories = category;

  if (product) {
    product = String(product)
      .toLowerCase()
      .trim()
      .replace(/\s+/g, " ");

    const searchTerms = expandSearchTerms(product);

    const individualWords = product.split(/\s+/).filter(w => w.length > 2);

    // Escape special regex chars so e.g. "geyser (install)" won't crash
    function _safeRx(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

    // Infer category slugs from the search term (e.g. "geyser installation" → "plumbing")
    const _inferredCats = _inferCategoriesFromSearch(product, searchTerms);

    // Stem variants of every word: "electricals" also queries \belectrical
    // and \belectric, so "Electric City" and "electrical fittings" match.
    // Word-boundary anchored to keep noise down; deduped via Set.
    const _stemRx = new Set();
    for (const w of [product, ...individualWords]) {
      for (const v of stemVariants(w)) {
        if (v.length >= 4) _stemRx.add("\\b" + _safeRx(v));
      }
    }

    const productOr = [
      // Admin search tags (curated): query, its stems and direct synonyms
      { searchTags: { $regex: _safeRx(product), $options: "i" } },
      ...[..._stemRx].map(rx => ({ searchTags: { $regex: rx, $options: "i" } })),
      ...searchTerms.map(term => ({ searchTags: { $regex: _safeRx(term), $options: "i" } })),
      { listedProducts:  { $regex: _safeRx(product), $options: "i" } },
      { products:        { $regex: _safeRx(product), $options: "i" } },
      { "rates.service": { $regex: _safeRx(product), $options: "i" } },
      { categories:      { $regex: _safeRx(product), $options: "i" } },
      { businessName:    { $regex: _safeRx(product), $options: "i" } },

      ...[..._stemRx].flatMap(rx => [
        { listedProducts:  { $regex: rx, $options: "i" } },
        { products:        { $regex: rx, $options: "i" } },
        { "rates.service": { $regex: rx, $options: "i" } },
        { categories:      { $regex: rx, $options: "i" } },
        { businessName:    { $regex: rx, $options: "i" } }
      ]),

      // Category-based match: "geyser installation" → categories: "plumbing"
      ..._inferredCats.map(cat => ({ categories: cat })),
      // Intent categories (rules + admin keywords, e.g. "magetsi" → electrical)
      ...(((_intent !== undefined ? _intent : ruleIntent(product))?.categories) || []).map(cat => ({ categories: cat })),

      ...searchTerms.flatMap(term => [
        { listedProducts:  { $regex: _safeRx(term), $options: "i" } },
        { products:        { $regex: _safeRx(term), $options: "i" } },
        { "rates.service": { $regex: _safeRx(term), $options: "i" } },
        { categories:      { $regex: _safeRx(term), $options: "i" } },
        { businessName:    { $regex: _safeRx(term), $options: "i" } }
      ]),

      ...individualWords.flatMap(word => [
        { listedProducts:  { $regex: _safeRx(word), $options: "i" } },
        { products:        { $regex: _safeRx(word), $options: "i" } },
        { "rates.service": { $regex: _safeRx(word), $options: "i" } },
        { categories:      { $regex: _safeRx(word), $options: "i" } }
      ])
    ];

    query.$and.push({ $or: productOr });
  }

// Pull a wide pool (categories can be large); relevance ordering below picks
// the best, so a seller who lists the exact item is never cut off by tier.
let results = await SupplierProfile.find(query)
    .sort({ tierRank: -1, credibilityScore: -1, rating: -1 })
    .limit(product ? 200 : 50)
    .lean();

  // If city was specified but returned 0 results, try without city restriction
  // so "valve brass harare" still finds results even if supplier is listed under
  // a different city spelling or area
  if (city && results.length === 0) {
    const relaxedQuery = { ...query };
    delete relaxedQuery["location.city"];
    results = await SupplierProfile.find(relaxedQuery)
      .sort({ tierRank: -1, credibilityScore: -1, rating: -1 })
      .limit(50)
      .lean();
  }

  // For service suppliers: if still 0 results with profileType filter, also try
  // without profileType restriction (catches suppliers whose profileType may be
  // stored differently or missing) - filter by category inferences instead
  if (profileType === "service" && results.length === 0) {
    const serviceRelaxedQuery = { ...query };
    delete serviceRelaxedQuery.profileType;
    delete serviceRelaxedQuery["location.city"];
    results = await SupplierProfile.find(serviceRelaxedQuery)
      .sort({ tierRank: -1, credibilityScore: -1, rating: -1 })
      .limit(50)
      .lean();
    // Keep only service-type suppliers from this fallback
    results = results.filter(s => s.profileType === "service");
  }

  // ── Fuzzy fallback (typos): only when every strict pass returned ZERO ─────
  // "electircals" won't match any regex, so as a last resort we pull active
  // suppliers (city first, then anywhere) and score their name/category/
  // products/services word-by-word: stem match OR bigram similarity >= 0.62.
  // Purely additive - it can never remove or reorder good strict results.
  if (product && results.length === 0) {
    try {
      const _fuzzyBase = {
        active: true,
        $and: [
          { $or: [{ suspended: false }, { suspended: { $exists: false } }] },
          { $or: [{ subscriptionStatus: "active" }, { subscriptionStatus: "trial" }] }
        ]
      };
      let _pool = [];
      if (city) {
        _pool = await SupplierProfile.find({ ..._fuzzyBase, "location.city": _cityRx(city) })
          .sort({ tierRank: -1, credibilityScore: -1 }).limit(300).lean();
      }
      if (_pool.length === 0) {
        _pool = await SupplierProfile.find(_fuzzyBase)
          .sort({ tierRank: -1, credibilityScore: -1 }).limit(300).lean();
      }

      const _qWords = String(product).toLowerCase().split(/\s+/).filter(w => w.length > 3);
      const _wordHits = (qw, textWords) => textWords.some(tw =>
        _stemsMatch(qw, tw) || _bigramSim(qw, tw) >= 0.62 || _typoClose(qw, tw)
      );

      results = _pool.filter(s => {
        const textWords = [
          s.businessName || "",
          ...(s.categories || []),
          ..._splitServiceBlobPublic(s.listedProducts),
          ..._splitServiceBlobPublic(s.products),
          ...((s.rates || []).map(r => r?.service || ""))
        ].join(" ").toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 3);
        return _qWords.some(qw => _wordHits(qw, textWords));
      }).slice(0, 30);

      if (results.length) {
        console.log(`[FUZZY FALLBACK] "${product}" strict=0 → fuzzy=${results.length} (${results.slice(0,5).map(s=>s.businessName).join(", ")})`);
      }
    } catch (fzErr) {
      console.warn("[FUZZY FALLBACK]", fzErr.message);
    }
  }

// AFTER:
const preFilterCount = results.length;

// Helper: split a potentially newline-joined blob into individual service names
function _splitServiceBlob(arr) {
  return (arr || []).flatMap(p => {
    if (!p || p === "pending_upload") return [];
    return String(p).split(/[\r\n,]+/).map(s => s.trim()).filter(s => s && s !== "pending_upload");
  });
}

results = results.filter((supplier) => {
  if (supplier?.profileType === "service") {
    const hasRates = (supplier.rates || []).some(r => normalizeProductName(r?.service || ""));
    const listedParts = _splitServiceBlob(supplier.listedProducts);
    const productParts = _splitServiceBlob(supplier.products);
    const hasListedProducts = listedParts.some(p => normalizeProductName(p));
    const hasProducts = productParts.some(p => normalizeProductName(p));
    const passes = hasRates || hasListedProducts || hasProducts || (supplier.searchTags || []).length > 0;
    if (!passes) console.log(`[TRACE-FILTER] REMOVED service supplier: ${supplier.businessName} rates=${hasRates} listed=${hasListedProducts} products=${hasProducts}`);
    return passes;
  }
const hasListedProducts = (supplier.listedProducts || []).some(
  p => p && p !== "pending_upload" && normalizeProductName(p)
);
const hasProducts = (supplier.products || []).some(
  p => p && p !== "pending_upload" && normalizeProductName(p)
);

// Keep this aligned with offer-building fallback:
// if listedProducts exists use it, otherwise allow products[].
const passes = hasListedProducts || hasProducts || (supplier.searchTags || []).length > 0;
  if (!passes) console.log(`[TRACE-FILTER] REMOVED product supplier: ${supplier.businessName} listed=${hasListedProducts} products=${hasProducts}`);
  return passes;
});
console.log(`[TRACE-FILTER] before filter: ${preFilterCount}, after filter: ${results.length}`);

  // Relevance first (best match + intent), paid tier only breaks ties.
  // Previously this list was ordered by tier alone, so a featured seller with
  // a loose match sat above a dedicated specialist.
  if (product && results.length > 1) {
    try {
      const _int = _intent !== undefined ? _intent : ruleIntent(product);
      const _rel = new Map(results.map(s => [String(s._id),
        scoreSupplierMatch(s, product) + intentBonus(s, _int)]));
      results.sort((a, b) =>
        (_rel.get(String(b._id)) - _rel.get(String(a._id))) ||
        ((b.tierRank || 0) - (a.tierRank || 0)) ||
        ((b.credibilityScore || 0) - (a.credibilityScore || 0)));
    } catch (_) {}
  }

  if (area && results.length > 1) {
    const areaLower = area.toLowerCase();
    results.sort((a, b) => {
      const aInArea = (a.location?.area || "").toLowerCase().includes(areaLower) ? 0 : 1;
      const bInArea = (b.location?.area || "").toLowerCase().includes(areaLower) ? 0 : 1;
      if (aInArea !== bInArea) return aInArea - bInArea;
      if (product) return 0;   // keep relevance order within the area group (stable sort)
      return (b.tierRank || 0) - (a.tierRank || 0);
    });
  }

  console.log(`[TRACE-RS-RESULT] returning ${results.length} suppliers: ${results.map(s => s.businessName + '|rates:' + (s.rates||[]).length + '|products:' + JSON.stringify(s.products||[]) + '|listed:' + JSON.stringify(s.listedProducts||[])).join(' || ')}`);
  return results.slice(0, 20);
}






function normalizeProductName(value = "") {
  return String(value || "")
    .toLowerCase()
    .trim()
    .replace(/[^\w\s]/g, "")
    .replace(/\s+/g, " ");
}



function tokenizeProductName(value = "") {
  return normalizeProductName(value)
    .split(" ")
    .map(s => s.trim())
    .filter(Boolean);
}

function getExpandedSearchTerms(searchTerm = "") {
  const base = normalizeProductName(searchTerm);
  if (!base) return [];

  const expanded = new Set([base]);

  for (const [key, values] of Object.entries(SEARCH_SYNONYMS || {})) {
    const normKey = normalizeProductName(key);
    const normValues = (values || []).map(v => normalizeProductName(v));

    if (base === normKey || normValues.includes(base) || base.includes(normKey) || normKey.includes(base)) {
      expanded.add(normKey);
      normValues.forEach(v => expanded.add(v));
    }
  }

  return [...expanded].filter(Boolean);
}

// -- Generic action/filler words that must not drive relevance on their own ---
// A plumber's "general repairs" should NOT count as a strong match for
// "isuzu bakkie service repair". Distinctive words (isuzu, bakkie, geyser...)
// drive scoring; these get stripped first. Never strips away the whole query.
const GENERIC_SEARCH_WORDS = new Set([
  "service", "services", "servicing", "repair", "repairs", "repairing",
  "fix", "fixing", "maintenance", "installation", "installations", "install",
  "installing", "fitting", "fittings", "fitment", "replacement", "replace",
  "overhaul", "overhauls", "and", "for", "the", "near", "best", "cheap",
  "affordable", "professional", "quality", "in", "at", "of", "my", "your"
]);
function stripGenericSearchWords(norm = "") {
  const toks = String(norm || "").split(" ").filter(Boolean);
  const kept = toks.filter(t => !GENERIC_SEARCH_WORDS.has(t));
  return kept.length ? kept.join(" ") : "";  // keep original if all-generic
}

// First non-empty catalogue/rate item for a supplier - used to keep a
// same-domain seller visible with one representative line.
function _firstRepresentativeItem(s) {
  const pick = (arr) => (arr || [])
    .map(x => String(x || "").trim())
    .find(x => x && x !== "pending_upload" && normalizeProductName(x));
  return pick(s?.listedProducts) || pick(s?.products) ||
    ((s?.rates || []).map(r => String(r?.service || "").trim())
      .find(x => x && normalizeProductName(x))) || "";
}

function scoreProductMatch(productName = "", searchTerm = "") {
  const productNorm = normalizeProductName(productName);
  const searchNorm = normalizeProductName(searchTerm);

  if (!productNorm || !searchNorm) return 0;

  if (productNorm === searchNorm) return 100;

  // Score against DISTINCTIVE words so generic action words ("service",
  // "repair", "installation") can't alone make an unrelated business match.
  const _effSearch = stripGenericSearchWords(searchNorm) || searchNorm;
  const expandedTerms = getExpandedSearchTerms(_effSearch);
  const productTokens = tokenizeProductName(productNorm);
  const scores = [];
  // DIRECT terms = the query, its stems and its own synonym entry. Everything
  // else in expandedTerms came in by reverse lookup (e.g. "electrician" pulls
  // in the "solar installation" entry, which pulls in "solar"). Those can
  // still show a seller as RELATED, but never as a STRONG match - this is what
  // put a cable shop above electricians for "find electrician harare".
  const _direct = new Set([_effSearch, ...stemVariants(_effSearch), ...expandSearchTerms(_effSearch).map(normalizeProductName)]);

  for (const term of expandedTerms) {
    const termTokens = tokenizeProductName(term);
    if (!termTokens.length) continue;

    let score = 0;

    if (productNorm.includes(term) || term.includes(productNorm)) {
      score += 40;
    }

    // Stem-aware overlap: "electricals" counts as matching "electrical",
    // "tyres" ↔ "tyre", "welder" ↔ "welding". Exact token equality still
    // scores identically - stems only ADD matches, never remove them.
    const overlap = termTokens.filter(t =>
      productTokens.includes(t) || productTokens.some(pt => _stemsMatch(t, pt))
    ).length;
    if (overlap) {
      score += Math.round((overlap / Math.max(termTokens.length, productTokens.length)) * 50);
    }

    if (productTokens[0] && termTokens[0] && productTokens[0] === termTokens[0]) {
      score += 10;
    }

    if (!_direct.has(term)) score = Math.min(score, 35);
    scores.push(score);
  }

  return scores.length ? Math.max(...scores) : 0;
}

function productMatchesSearch(productName = "", searchTerm = "") {
  return scoreProductMatch(productName, searchTerm) >= 45;
}
function buildProductSearchOffersFromSupplier(supplier, searchTerm = "") {
  const offers = [];
  const seen = new Set();

  if (!supplier) return offers;

  // ── SERVICE SUPPLIERS ──────────────────────────────────────────────────
  if (supplier.profileType === "service") {

    // 1. Use rates[] if the supplier has set prices
    for (const rate of (supplier.rates || [])) {
      const serviceName = String(rate?.service || "").trim();
      const rawRate = String(rate?.rate || "").trim();
      if (!serviceName || !normalizeProductName(serviceName)) continue;

      const amountMatch = rawRate.match(/^\$?\s*(\d+(?:\.\d+)?)/);
      const amount = amountMatch ? Number(amountMatch[1]) : null;
      const unit = rawRate.includes("/") ? rawRate.split("/")[1].trim() || "job" : "job";

      const dedupeKey = `${supplier._id}:${normalizeProductName(serviceName)}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      offers.push({
        supplierId: String(supplier._id),
        supplierName: supplier.businessName || "Supplier",
        supplierPhone: supplier.phone || "",
        supplierLocation: `${supplier.location?.area || ""}, ${supplier.location?.city || ""}`.replace(/^,\s*|,\s*$/g, ""),
        supplierArea: supplier.location?.area || "",
        supplierCity: supplier.location?.city || "",
        supplierTier: supplier.tier || "",
        supplierRating: typeof supplier.rating === "number" ? supplier.rating : 0,
        profileType: "service",
        deliveryText: supplier.travelAvailable ? "🚗 Mobile service" : "📍 Visit provider",
        product: serviceName,
        pricePerUnit: typeof amount === "number" && !Number.isNaN(amount) ? amount : null,
        unit,
        matchSource: "rates",
        matchScore: scoreProductMatch(serviceName, searchTerm)
      });
    }

    // ── RELEVANCE FILTER FOR RATES ───────────────────────────────────────────
    // Previously EVERY rate shipped as an offer, so a renovations company with
    // 36 rates flooded a "plumber" search with "architraves installation" rows,
    // starved the result cap, and buried real plumbers. Now only rates that
    // relate to the search survive (score >= 20), best-first, max 8. If none
    // relate, we fall through to products/listedProducts matching below; if
    // that also finds nothing, ONE representative line keeps the seller
    // visible (they matched the DB query via category/synonyms) ranked last -
    // nobody is left out, but noise can't outrank relevance.
    let _repRateOffer = null;
    if (offers.length) {
      const _byScore = offers.slice().sort((a, b) => (b.matchScore || 0) - (a.matchScore || 0));
      _repRateOffer  = _byScore[0] || null;
      const _matched = _byScore.filter(o => (o.matchScore || 0) >= 20);
      offers.length = 0;
      if (_matched.length) offers.push(..._matched.slice(0, 12));
    }

    // 2. No rates set yet - show all items from products[] and listedProducts[],
    //    sorted so matching items appear first.
    //    runSupplierSearch already confirmed this supplier matches the query,
    //    so we show their full offering so buyers can compare and see everything.
     // 2. No rates set yet - only return matching items from products[] / listedProducts[].
    // Do NOT expand to the full service catalogue in buyer search results.
    if (offers.length === 0) {
      const visibleSourceItems = (supplier.listedProducts || []).length
        ? (supplier.listedProducts || [])
        : (supplier.products || []);

      const normalizedSearch = normalizeProductName(searchTerm || "");
      const exactMatches = [];
      const partialMatches = [];

      for (const serviceNameRaw of visibleSourceItems) {
        const serviceName = String(serviceNameRaw || "").trim();
        const normalizedServiceName = normalizeProductName(serviceName);

        if (!serviceName || !normalizedServiceName) continue;
        if (serviceName === "pending_upload") continue;

        const dedupeKey = `${supplier._id}:${normalizedServiceName}`;
        if (seen.has(dedupeKey)) continue;

        if (normalizedSearch && normalizedServiceName === normalizedSearch) {
          exactMatches.push(serviceName);
          continue;
        }

        if (productMatchesSearch(serviceName, searchTerm)) {
          partialMatches.push(serviceName);
        }
      }

      const matchedServices = exactMatches.length ? exactMatches : partialMatches;

      for (const serviceName of matchedServices) {
        const normalizedServiceName = normalizeProductName(serviceName);
        const dedupeKey = `${supplier._id}:${normalizedServiceName}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);

        offers.push({
          supplierId: String(supplier._id),
          supplierName: supplier.businessName || "Supplier",
          supplierPhone: supplier.phone || "",
          supplierLocation: `${supplier.location?.area || ""}, ${supplier.location?.city || ""}`.replace(/^,\s*|,\s*$/g, ""),
          supplierArea: supplier.location?.area || "",
          supplierCity: supplier.location?.city || "",
          supplierTier: supplier.tier || "",
          supplierRating: typeof supplier.rating === "number" ? supplier.rating : 0,
          profileType: "service",
          deliveryText: supplier.travelAvailable ? "🚗 Mobile service" : "📍 Visit provider",
          product: serviceName,
          pricePerUnit: null,
          unit: "job",
          matchSource: (supplier.listedProducts || []).length ? "listedProducts" : "products",
          matchScore: scoreProductMatch(serviceName, searchTerm)
        });
      }
    }

    // Best matches first (the buyer's hint line = this seller's first offer),
    // capped per seller - the numbered list shows one line per seller anyway.
    offers.sort((a, b) => (b.matchScore || 0) - (a.matchScore || 0));
    if (offers.length === 0 && _repRateOffer) {
      offers.push({ ..._repRateOffer, matchScore: 0 });
    }
    return offers.slice(0, 12);
  }

  // ── PRODUCT SUPPLIERS ──────────────────────────────────────────────────
   // STRICT buyer visibility:
  // use listedProducts when present,
  // but if listedProducts is still empty for an active supplier,
  // temporarily fall back to products[] so search does not go blank.
  const visibleSourceItems = (supplier.listedProducts || []).some(
    p => p && p !== "pending_upload" && normalizeProductName(p)
  )
    ? (supplier.listedProducts || [])
    : (supplier.products || []);

  const allowedNames = new Set(
    visibleSourceItems
      .filter(p => p && p !== "pending_upload")
      .map(p => normalizeProductName(p))
      .filter(Boolean)
  );

  for (const price of (supplier.prices || [])) {
    const normalizedPriceProduct = normalizeProductName(price?.product || "");
    if (!normalizedPriceProduct) continue;
    if (price?.inStock === false) continue;
    if (!allowedNames.has(normalizedPriceProduct)) continue;
    if (!productMatchesSearch(price?.product || "", searchTerm)) continue;
    const dedupeKey = `${supplier._id}:${normalizedPriceProduct}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    offers.push({
      supplierId: String(supplier._id),
      supplierName: supplier.businessName || "Supplier",
      supplierPhone: supplier.phone || "",
      supplierLocation: `${supplier.location?.area || ""}, ${supplier.location?.city || ""}`.replace(/^,\s*|,\s*$/g, ""),
      supplierArea: supplier.location?.area || "",
      supplierCity: supplier.location?.city || "",
      supplierTier: supplier.tier || "",
      supplierRating: typeof supplier.rating === "number" ? supplier.rating : 0,
      profileType: "product",
      deliveryText: supplier.delivery?.available ? "🚚 Delivery available" : "🏠 Collection only",
      product: price?.product || "",
      pricePerUnit: typeof price?.amount === "number" ? Number(price.amount) : null,
      unit: price?.unit || "each",
      matchSource: "prices",
      matchScore: scoreProductMatch(price?.product || "", searchTerm)
    });
  }

  for (const product of visibleSourceItems) {
    const normalizedVisibleProduct = normalizeProductName(product);
    if (!normalizedVisibleProduct) continue;
    if (product === "pending_upload") continue;
    if (!productMatchesSearch(product, searchTerm)) continue;

    const dedupeKey = `${supplier._id}:${normalizedVisibleProduct}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    offers.push({
      supplierId: String(supplier._id),
      supplierName: supplier.businessName || "Supplier",
      supplierPhone: supplier.phone || "",
      supplierLocation: `${supplier.location?.area || ""}, ${supplier.location?.city || ""}`.replace(/^,\s*|,\s*$/g, ""),
      supplierArea: supplier.location?.area || "",
      supplierCity: supplier.location?.city || "",
      supplierTier: supplier.tier || "",
      supplierRating: typeof supplier.rating === "number" ? supplier.rating : 0,
      profileType: "product",
      deliveryText: supplier.delivery?.available ? "🚚 Delivery available" : "🏠 Collection only",
      product,
      pricePerUnit: null,
      unit: "each",
      matchSource: (supplier.listedProducts || []).length ? "listedProducts" : "products",
      matchScore: scoreProductMatch(product, searchTerm)
    });
  }
  // Best matches first, capped per seller (hint = first offer per seller)
  offers.sort((a, b) => (b.matchScore || 0) - (a.matchScore || 0));
  return offers.slice(0, 12);
}

export async function runSupplierOfferSearch({ city, category, product, profileType, area, _noWiderPass = false, _aiTried = false }) {
  // What does the buyer mean? (rules first; Claude only for unknown words)
  let _intent = null;
  try {
    if (product) {
      const _syn = expandSearchTerms(String(product).toLowerCase().trim());
      _intent = await getSearchIntent(product, { knownToSynonyms: _syn.length > 1 });
    } else if (category) {
      _intent = { categories: [category], profileType: null, source: "category" };
    }
  } catch (_) { _intent = null; }

  const suppliers = await runSupplierSearch({ city, category, product, profileType, area, _intent });

  console.log(`[OFFER SEARCH] product="${product}" city="${city}" area="${area}" → ${suppliers.length} suppliers found`);
  suppliers.forEach(s => {
    console.log(`  supplier: ${s.businessName} | profileType: ${s.profileType} | rates: ${s.rates?.length || 0} | products: ${JSON.stringify(s.products || [])} | listedProducts: ${JSON.stringify(s.listedProducts || [])}`);
  });

  let offers = suppliers.flatMap(supplier => {
    const built = buildProductSearchOffersFromSupplier(supplier, product || category || "");
    console.log(`  → built ${built.length} offers from ${supplier.businessName}`);
    return built.map((offer, idx) => ({
        ...offer,
        sortTierRank: typeof supplier.tierRank === "number" ? supplier.tierRank : 0,
        sortCredibility: typeof supplier.credibilityScore === "number" ? supplier.credibilityScore : 0,
        sortPosition: idx
      }));
  });

  // -- Domain top-in: same-trade sellers with no exact item still surface ------
  // A car-parts business (category car_supplies) should appear for a make/car
  // search even if it doesn't list that exact model, ranked LAST. Only fires
  // for suppliers whose CATEGORY matches the search's inferred domain, so it
  // can never pull an unrelated trade into results. Also protects same-domain
  // service sellers (e.g. a plumber who never typed "geyser") from the gate.
  try {
    const _domainCats = [...new Set([
      ..._inferCategoriesFromSearch(product || "", expandSearchTerms(product || "")),
      ...((_intent && _intent.categories) || [])
    ])];
    if (_domainCats.length) {
      const _haveOffer = new Set(offers.map(o => o.supplierId));
      for (const s of suppliers) {
        if (_haveOffer.has(String(s._id))) continue;
        const _sc = (s.categories || []).map(c => (c || "").toLowerCase());
        if (!_sc.some(c => _domainCats.includes(c))) continue;
        const _rep = _firstRepresentativeItem(s);
        if (!_rep) continue;
        offers.push({
          supplierId: String(s._id),
          supplierName: s.businessName || "Supplier",
          supplierPhone: s.phone || "",
          supplierLocation: `${s.location?.area || ""}, ${s.location?.city || ""}`.replace(/^,\s*|,\s*$/g, ""),
          supplierArea: s.location?.area || "",
          supplierCity: s.location?.city || "",
          supplierTier: s.tier || "",
          supplierRating: typeof s.rating === "number" ? s.rating : 0,
          profileType: s.profileType || "service",
          deliveryText: s.profileType === "service"
            ? (s.travelAvailable ? "🚗 Mobile service" : "📍 Visit provider")
            : (s.delivery?.available ? "🚚 Delivery available" : "🏠 Collection only"),
          product: _rep,
          pricePerUnit: null,
          unit: s.profileType === "service" ? "job" : "each",
          matchSource: "category",
          matchScore: 8,
          sortTierRank: typeof s.tierRank === "number" ? s.tierRank : 0,
          sortCredibility: typeof s.credibilityScore === "number" ? s.credibilityScore : 0,
          sortPosition: 99
        });
      }
    }
  } catch (_dtErr) { console.warn("[DOMAIN TOPIN]", _dtErr.message); }

  // ── Tag top-in: sellers the admin tagged for this search always surface ────
  // (with their best item as the hint), and rank as a strong match.
  const _tagBy = new Map();
  if (product) {
    const _haveOffer2 = new Set(offers.map(o => o.supplierId));
    for (const s of suppliers) {
      const tg = tagScore(s, product);
      if (!tg) continue;
      _tagBy.set(String(s._id), tg);
      if (_haveOffer2.has(String(s._id))) continue;
      const _rep = _firstRepresentativeItem(s) || (s.searchTags || [])[0] || "";
      if (!_rep) continue;
      offers.push({
        supplierId: String(s._id),
        supplierName: s.businessName || "Supplier",
        supplierPhone: s.phone || "",
        supplierLocation: `${s.location?.area || ""}, ${s.location?.city || ""}`.replace(/^,\s*|,\s*$/g, ""),
        supplierArea: s.location?.area || "",
        supplierCity: s.location?.city || "",
        supplierTier: s.tier || "",
        supplierRating: typeof s.rating === "number" ? s.rating : 0,
        profileType: s.profileType || "service",
        deliveryText: s.profileType === "service"
          ? (s.travelAvailable ? "🚗 Mobile service" : "📍 Visit provider")
          : (s.delivery?.available ? "🚚 Delivery available" : "🏠 Collection only"),
        product: _rep,
        pricePerUnit: null,
        unit: s.profileType === "service" ? "job" : "each",
        matchSource: "tags",
        matchScore: tg,
        sortTierRank: typeof s.tierRank === "number" ? s.tierRank : 0,
        sortCredibility: typeof s.credibilityScore === "number" ? s.credibilityScore : 0,
        sortPosition: 98
      });
    }
  }

  // ── Nearby top-up: too few local sellers → add sellers from other cities ──
  // "find plumber harare" with only 1-3 Harare sellers now also shows e.g.
  // "noddah plumbers" from another city, ranked BELOW every local seller,
  // with their own city visible on the line. Never triggers when local
  // choice is healthy, never removes or reorders local results.
  if (city && !_noWiderPass) {
    const _localSup = new Set(offers.map(o => o.supplierId));
    if (_localSup.size < 4) {
      try {
        const wider = await runSupplierOfferSearch({ category, product, profileType, _noWiderPass: true, _aiTried: true });
        const _extraSup = new Set();
        const keep = [];
        for (const o of wider) {
          if (_localSup.has(o.supplierId)) continue;
          if (!_extraSup.has(o.supplierId)) {
            if (_extraSup.size >= 6) continue;
            _extraSup.add(o.supplierId);
          }
          keep.push({ ...o, _nonLocal: 1 });
        }
        if (keep.length) {
          console.log(`[NEARBY TOPUP] "${product}" in ${city}: locals=${_localSup.size} → +${_extraSup.size} sellers from other cities`);
          offers = [...offers, ...keep];
        }
      } catch (ntErr) {
        console.warn("[NEARBY TOPUP]", ntErr.message);
      }
    }
  }

  // ── Relevance-aware ranking (Google-style: relevance first, then rank) ────
  // A seller's relevance = their best-matching item. Bands: strong (>=45),
  // related (>=20), category-only (0). Within a band the commercial order is
  // unchanged: priced offers, then tier, credibility, rating. So a featured
  // renovator with one geyser rate can no longer outrank a dedicated plumbing
  // company, but featured sellers still lead among equally relevant peers.
  const _relBySupplier = new Map();
  for (const o of offers) {
    const r = _relBySupplier.get(o.supplierId) || 0;
    if ((o.matchScore || 0) > r) _relBySupplier.set(o.supplierId, o.matchScore || 0);
  }
  // Intent adjustment: an electrician outranks a cable shop for "electrician",
  // and the reverse for "cable". Only applied to sellers that already matched
  // (relevance > 0), so it re-orders results - it never invents a match.
  for (const [id, tg] of _tagBy) {
    if ((_relBySupplier.get(id) || 0) < tg) _relBySupplier.set(id, tg);
  }
  if (_intent) {
    const _supById = new Map(suppliers.map(s => [String(s._id), s]));
    for (const id of new Set(offers.map(o => o.supplierId))) {
      const r = _relBySupplier.get(id) || 0;
      const sup = _supById.get(id);
      if (!sup) continue;
      const b = intentBonus(sup, _intent);
      if (r > 0 || b >= 20) _relBySupplier.set(id, Math.max(1, r + b));
    }
  }
  const _band = id => {
    const r = _relBySupplier.get(id) || 0;
    // 3 = exact/near-exact (an exact item or service name), 2 = strong,
    // 1 = related, 0 = category-only. Price/tier only order sellers WITHIN a band.
    return r >= 90 ? 3 : r >= 45 ? 2 : r >= 20 ? 1 : 0;
  };

  // -- Relevance gate: when genuinely-related sellers exist, drop the
  // category-only "representative" noise (relevance 0). Prevents a car-service
  // search listing plumbers/funeral agents that only matched a generic word.
  // Skipped when nothing scored >=20 (weak query) so we never blank out results.
  const _relValues = [..._relBySupplier.values()];
  const _bestRel = _relValues.length ? Math.max(..._relValues) : 0;
  if (_bestRel >= 20) {
    const _before = offers.length;
    offers = offers.filter(o => (_relBySupplier.get(o.supplierId) || 0) > 0);
    if (offers.length !== _before) {
      console.log(`[RELEVANCE GATE] "${product}" bestRel=${_bestRel} -> ${_before}->${offers.length} offers (dropped 0-relevance sellers)`);
    }
  }

  // ── Category-first ────────────────────────────────────────────────────────
  // When the buyer names a trade/category ("electrician", "plumbers",
  // "trades"), sellers CLASSIFIED in that category come first - ordered by how
  // well their items/tags match - then sellers who only mention it in an item.
  // For product searches ("cement", "10mm cable") the item match leads and the
  // category breaks ties, so the shop that actually lists the item is first.
  const _intCats = new Set((_intent && _intent.categories) || []);
  const _supCats = new Map(suppliers.map(s => [String(s._id), (s.categories || [])]));
  const _catHit = id => (_supCats.get(id) || []).some(c => _intCats.has(c)) ? 1 : 0;
  const _catFirst = !!(_intent && _intent.named && _intent.kind !== "product" && _intCats.size);

  offers.sort((a, b) => {
    if ((a._nonLocal || 0) !== (b._nonLocal || 0)) return (a._nonLocal || 0) - (b._nonLocal || 0);
    if (_catFirst) {
      const c = _catHit(b.supplierId) - _catHit(a.supplierId);
      if (c) return c;
    }
    const bandDiff = _band(b.supplierId) - _band(a.supplierId);
    if (bandDiff) return bandDiff;
    if (_intCats.size) {
      const c2 = _catHit(b.supplierId) - _catHit(a.supplierId);
      if (c2) return c2;
    }
    const aHasPrice = a.pricePerUnit !== null ? 0 : 1;
    const bHasPrice = b.pricePerUnit !== null ? 0 : 1;
    if (aHasPrice !== bHasPrice) return aHasPrice - bHasPrice;

    if (b.sortTierRank !== a.sortTierRank) return b.sortTierRank - a.sortTierRank;
    if (b.sortCredibility !== a.sortCredibility) return b.sortCredibility - a.sortCredibility;
    if (b.supplierRating !== a.supplierRating) return b.supplierRating - a.supplierRating;
    if ((b.matchScore || 0) !== (a.matchScore || 0)) return (b.matchScore || 0) - (a.matchScore || 0);

    return a.product.localeCompare(b.product);
  });

  // ── Fairness cap: every matching seller keeps a seat ──────────────────────
  // The old flat slice(0,50) let two big-catalogue sellers consume the whole
  // cap, silently dropping other matching sellers ("2 sellers found" when 4
  // matched). Now the first (= best) offer of EVERY seller is guaranteed a
  // place, in ranked order, before remaining offers fill the cap.
  const _firstOfSupplier = [];
  const _rest = [];
  const _seenSup = new Set();
  for (const o of offers) {
    if (!_seenSup.has(o.supplierId)) { _seenSup.add(o.supplierId); _firstOfSupplier.push(o); }
    else _rest.push(o);
  }
  let _final = [..._firstOfSupplier, ..._rest].slice(0, Math.max(60, _firstOfSupplier.length));

  // ── AI rescue: nothing found → ask Claude what the buyer meant, retry once ─
  // "mupombi harare", "electrishan", "someone to fix my geyser" → plumber etc.
  if (!_final.length && product && !_aiTried && aiEnabled()) {
    try {
      const ai = await aiInterpret(product);
      const tries = [...new Set([ai?.query, ...(ai?.alternatives || [])]
        .map(t => String(t || "").toLowerCase().trim())
        .filter(t => t && t !== String(product).toLowerCase().trim()))].slice(0, 3);
      for (const t of tries) {
        const res = await runSupplierOfferSearch({
          city: city || ai?.city || null, category,
          product: t, profileType: profileType || null, area, _noWiderPass, _aiTried: true
        });
        if (res.length) {
          console.log(`[SEARCH AI RESCUE] "${product}" → "${t}" (${res.length} offers)`);
          return res.map(o => ({ ...o, _aiRewrite: t }));
        }
      }
    } catch (e) { console.warn("[SEARCH AI RESCUE]", e.message); }
  }
  return _final;
}

export function formatSupplierOfferResults(offers = [], searchTerm = "") {
  return offers.map((offer) => {
    const priceText =
      offer.pricePerUnit !== null
        ? `$${Number(offer.pricePerUnit).toFixed(2)}/${offer.unit || "each"}`
        : "Price on request";

    const locationText = [offer.supplierArea, offer.supplierCity].filter(Boolean).join(", ");
    const desc = [
      locationText ? `📍 ${locationText}` : "",
      offer.deliveryText || ""
    ].filter(Boolean).join(" · ");

    return {
      id: `sup_offer_pick_${offer.supplierId}_${encodeURIComponent(offer.product)}`,
      title: offer.product.slice(0, 72),
      description: `${priceText} · 🏪 ${offer.supplierName} · ${desc}`.slice(0, 72)
    };
  });
}


export function formatSupplierResults(suppliers, city, searchTerm) {
  if (!suppliers || !suppliers.length) return [];

  const normalizedSearchTerm = normalizeProductName(searchTerm || "");

  return suppliers.map((s) => {
    const badge = s.tier === "corporate" ? "🏢 "
      : s.tier === "featured" ? "🔥 "
      : s.tier === "pro" ? "⭐ " : "";

   const delivery = s.profileType === "service"
  ? (s.travelAvailable ? "🚗 Mobile service" : "📍 Visit us")
  : (s.delivery?.available ? "🚚 Delivers" : "🏠 Collect");

    const min = s.minOrder > 0 ? ` · Min $${s.minOrder}` : "";
    const rating = typeof s.rating === "number" ? ` · ⭐${s.rating.toFixed(1)}` : "";

let matchHint = "";
if (normalizedSearchTerm && s.profileType === "service" && s.rates?.length) {
  const match = s.rates.find(r => {
    const serviceName = normalizeProductName(r?.service || "");
    return serviceName && (serviceName.includes(normalizedSearchTerm) || normalizedSearchTerm.includes(serviceName));
  });
  if (match) matchHint = ` · ${match.service} ${match.rate}`;
} else if (normalizedSearchTerm && s.profileType === "service" && !s.rates?.length) {
  // No rates yet - show a matching product/service name as the hint
  const allItems = [...(s.listedProducts || []), ...(s.products || [])];
  const matchedItem = allItems.find(p => {
    const norm = normalizeProductName(p || "");
    return norm && (norm.includes(normalizedSearchTerm) || normalizedSearchTerm.includes(norm));
  });
  if (matchedItem) matchHint = ` · ${matchedItem}`;
  else matchHint = ` · ${allItems[0] || ""}`.trimEnd();
} else if (normalizedSearchTerm) {
      // Allow prices from listedProducts OR products[] (for suppliers without a listed cap)
      const allowedNames = new Set(
        [...(s.listedProducts || []), ...(s.products || [])]
          .map(p => normalizeProductName(p))
          .filter(Boolean)
      );

      const match = (s.prices || []).find(p => {
        const productName = normalizeProductName(p?.product || "");
        return productName &&
          p?.inStock !== false &&
          allowedNames.has(productName) &&
          (productName.includes(normalizedSearchTerm) || normalizedSearchTerm.includes(productName));
      });

      if (match) matchHint = ` · $${match.amount}/${match.unit}`;
    }
  // Silent trial sellers (services/sellerTrial.js): no phone / website in results
  const contactHint = s.contactDetails && s.trialActive !== true ? ` • 📞 ${String(s.contactDetails).slice(0, 28)}` : "";
const websiteHint = s.website && s.trialActive !== true ? ` • 🌐 ${String(s.website).slice(0, 28)}` : "";

return {
  id: `sup_shop_${s._id}`,
  title: `${badge}${s.businessName}`,
  description: `${delivery}${min}${rating}${matchHint}${contactHint}${websiteHint}`
};
  });
}

// ── Suburb → City mapping ─────────────────────────────────────────────────
const SUBURB_TO_CITY = {
  // Harare suburbs
  "avondale": "Harare",
  "borrowdale": "Harare",
  "malbereign": "Harare",
  "malborough": "Harare",
  "marlborough": "Harare",
  "mabelreign": "Harare",
  "mbare": "Harare",
  "highfield": "Harare",
  "glen view": "Harare",
  "glenview": "Harare",
  "budiriro": "Harare",
  "cbd":"Harare",
  "kuwadzana": "Harare",
  "dzivarasekwa": "Harare",
 "dzivarasekwa extension": "Harare",
  "hatfield": "Harare",
  "greendale": "Harare",
  "msasa": "Harare",
  "eastlea": "Harare",
  "waterfalls": "Harare",
  "glen norah": "Harare",
  "glennorah": "Harare",
  "mufakose": "Harare",
  "chitungwiza": "Harare",
  "ruwa": "Harare",
  "zimre park":"Harare",
  "gazebo":"Harare",
  "damafalls":"Harare",
  "epworth": "Harare",
  "tafara": "Harare",
  "mabvuku": "Harare",
  "highlands": "Harare",
  "mount pleasant": "Harare",
  "belgravia": "Harare",
  "milton park": "Harare",
  "milton": "Harare",
  "newlands": "Harare",
  "chisipite": "Harare",
  "gunhill": "Harare",
  "greencroft": "Harare",
  "greystone": "Harare",
  "strathaven": "Harare",
  "alexandra park": "Harare",
  "alex park": "Harare",
  "braeside": "Harare",
  "arcadia": "Harare",
  "southerton": "Harare",
  "workington": "Harare",
  "willowvale": "Harare",
  "graniteside": "Harare",
  "industrial": "Harare",
  "seke": "Harare",
  "norton": "Harare",
  "dzivaresekwa": "Harare",
  "kambuzuma": "Harare",
  "warren park": "Harare",
  "warren": "Harare",

  // - suburbs
  "nkulumane": "Bulawayo",
  "luveve": "Bulawayo",
  "entumbane": "Bulawayo",
  "njube": "Bulawayo",
  "mpopoma": "Bulawayo",
  "lobengula": "Bulawayo",
  "makokoba": "Bulawayo",
  "tshabalala": "Bulawayo",
  "pelandaba": "Bulawayo",
  "mabutweni": "Bulawayo",
  "emakhandeni": "Bulawayo",
  "pumula": "Bulawayo",
  "iminyela": "Bulawayo",
  "cowdray park": "Bulawayo",
  "cowdray": "Bulawayo",
  "magwegwe": "Bulawayo",
  "mahatshula":"Bulawayo",
  "selbourne": "Bulawayo",
  "hillside": "Bulawayo",
  "suburbs": "Bulawayo",
  "white city": "Bulawayo",

  // Mutare suburbs
  "sakubva": "Mutare",
  "dangamvura": "Mutare",
  "chikanga": "Mutare",
  "hobhouse": "Mutare",
  "paulington": "Mutare",
  "tiger's kloof": "Mutare",

  // Gweru suburbs
  "mambo": "Gweru",
  "mkoba": "Gweru",
  "senga": "Gweru",
  "ascot": "Gweru",

  // Masvingo suburbs
  "mucheke": "Masvingo",
  "rujeko": "Masvingo",
  "eastvale": "Masvingo",

  // Kwekwe suburbs  
  "mbizo": "Kwekwe",
  "amaveni": "Kwekwe",
  "oh well": "Kwekwe",

  // Chinhoyi suburbs
  "chinhoyi heights": "Chinhoyi",
  "mhangura": "Chinhoyi",

  //Murehwa suburbs
  "macheke": "Murehwa",

  // Victoria Falls areas
  "victoria falls": "Victoria Falls",
  "vic falls": "Victoria Falls",
  "chinotimba": "Victoria Falls",
  "mkhosana": "Victoria Falls",
  "mlalankunzi": "Victoria Falls",
  "aerodrome": "Victoria Falls",
  "victoria falls town": "Victoria Falls",
  "falls way": "Victoria Falls",
  "parkway": "Victoria Falls",
  "westwood": "Victoria Falls",
  "chamabondo": "Victoria Falls",

  // Kariba areas
  "kariba": "Kariba",
  "kariba heights": "Kariba",
  "mahombekombe": "Kariba",
  "nyamhunga": "Kariba",
  "charara": "Kariba",
  "andora harbour": "Kariba",
  "kariba town": "Kariba",
  "caribbea bay": "Kariba",

  // Hwange areas
  "hwange": "Hwange",
  "hwange town": "Hwange",
  "empumalanga": "Hwange",
  "hwange colliery": "Hwange",
  "victoria falls road hwange": "Hwange",
  "baobab": "Hwange",
  "crossroads hwange": "Hwange",

  // Binga areas
  "binga": "Binga",
  "binga town": "Binga",
  "lusulu": "Binga",
  "siachilaba": "Binga",

  // Nyanga areas
  "nyanga": "Nyanga",
  "nyanga town": "Nyanga",
  "troutbeck": "Nyanga",
  "juliasdale": "Nyanga",
  "mtarazi": "Nyanga",
  "rhodes nyanga": "Nyanga",

  // Beitbridge areas
  "beitbridge": "Beitbridge",
  "beitbridge town": "Beitbridge",
  "dulibadzimu": "Beitbridge",

  // Zvishavane areas
  "zvishavane": "Zvishavane",
  "maglas": "Zvishavane",
  "mandava": "Zvishavane",
};

function normalizeLocationPart(value = "") {
  return String(value || "")
    .toLowerCase()
    .trim()
    .replace(/[^\w\s]/g, "")
    .replace(/\s+/g, " ");
}

function toTitleCase(value = "") {
  return String(value || "")
    .split(" ")
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

// ── Parse shortcode search from raw text ─────────────────────────────────────
// Handles: "find cement", "find plumber harare", "find cement mbare" etc.
// Lives here - AFTER SUBURB_TO_CITY (const) and toTitleCase so both are defined.
// ── Parse shortcode search from raw text ─────────────────────────────────────
// Handles: "find cement", "find plumber harare", "find cement mbare",
//          "find dentist avondale", "find cleaner borrowdale harare",
//          "find electrician mbare harare"
// Scans ALL word-window positions so city/suburb can appear anywhere in the
// phrase. Both city and suburb can be present simultaneously.
export function parseShortcodeSearch(input = "") {
  const _SUBURBS = {"avondale":"Harare","borrowdale":"Harare","cbd":"Harare","mbare":"Harare","highfield":"Harare","hatfield":"Harare","greendale":"Harare","greencroft":"Harare","msasa":"Harare","eastlea":"Harare","waterfalls":"Harare","mufakose":"Harare","chitungwiza":"Harare","ruwa":"Harare","epworth":"Harare","tafara":"Harare","mabvuku":"Harare","highlands":"Harare","mount pleasant":"Harare","belgravia":"Harare","milton park":"Harare","newlands":"Harare","chisipite":"Harare","gunhill":"Harare","greystone":"Harare","strathaven":"Harare","braeside":"Harare","arcadia":"Harare","southerton":"Harare","workington":"Harare","willowvale":"Harare","graniteside":"Harare","seke":"Harare","norton":"Harare","kambuzuma":"Harare","warren park":"Harare","glen view":"Harare","glenview":"Harare","budiriro":"Harare","kuwadzana":"Harare","dzivarasekwa":"Harare","malbelreign":"Harare","mabelreign":"Harare","malborough":"Harare","marlborough":"Harare","glen norah":"Harare","glennorah":"Harare","nkulumane":"Bulawayo","luveve":"Bulawayo","entumbane":"Bulawayo","njube":"Bulawayo","mpopoma":"Bulawayo","lobengula":"Bulawayo","makokoba":"Bulawayo","tshabalala":"Bulawayo","pumula":"Bulawayo","cowdray park":"Bulawayo","magwegwe":"Bulawayo","hillside":"Bulawayo","white city":"Bulawayo","sakubva":"Mutare","dangamvura":"Mutare","chikanga":"Mutare","mambo":"Gweru","mkoba":"Gweru","senga":"Gweru","ascot":"Gweru","mucheke":"Masvingo","rujeko":"Masvingo","mbizo":"Kwekwe","amaveni":"Kwekwe", "macheke":"Murehwa"};
  const _CITIES = ["harare","bulawayo","mutare","gweru","masvingo","kwekwe","kadoma","chinhoyi","victoria falls","murehwa"];

  const raw = String(input || "").toLowerCase().trim()
    .replace(/^find\s+/i, "").replace(/^search\s+/i, "").replace(/^s\s+/i, "").replace(/\s+/g, " ");
  if (!raw) return null;

  function _tc(v) { return String(v||"").split(" ").filter(Boolean).map(p=>p[0].toUpperCase()+p.slice(1)).join(" "); }

  const words = raw.split(" ").filter(Boolean);
  if (!words.length) return null;

  let city=null, area=null, cityIdx=-1, cityLen=0, areaIdx=-1, areaLen=0;

  // Pass 1: find city name at ANY position in phrase
  outer1: for (let len=Math.min(2,words.length); len>=1; len--) {
    for (let i=0; i<=words.length-len; i++) {
      const c = words.slice(i,i+len).join(" ");
      if (_CITIES.includes(c)) { city=_tc(c); cityIdx=i; cityLen=len; break outer1; }
    }
  }

  // Pass 2: find suburb at ANY position in phrase
  outer2: for (let len=Math.min(3,words.length); len>=1; len--) {
    for (let i=0; i<=words.length-len; i++) {
      if (i===cityIdx && len===cityLen) continue;
      const c = words.slice(i,i+len).join(" ");
      if (_SUBURBS[c]) { area=_tc(c); areaIdx=i; areaLen=len; if(!city) city=_SUBURBS[c]; break outer2; }
    }
  }

  // Strip city+suburb words to get the product term
  const remove = [];
  if (cityIdx>=0) remove.push([cityIdx, cityIdx+cityLen]);
  if (areaIdx>=0) remove.push([areaIdx, areaIdx+areaLen]);
  remove.sort((a,b)=>a[0]-b[0]);
  const productWords = words.filter((_,i) => !remove.some(([s,e])=>i>=s&&i<e));
  const product = productWords.join(" ").trim();

  return { product: product||raw, city, area };
}
function parseQueryWithCity(query = "") {
  const KNOWN_CITIES = [
    "harare", "-", "mutare", "gweru", "masvingo",
    "kwekwe", "kadoma", "chinhoyi", "victoria falls"
  ];

  const normalizedQuery = normalizeLocationPart(query);
  const words = normalizedQuery.split(/\s+/).filter(Boolean);
  let city = null;
  let area = null;
  let productWords = words;

  // ── Step 1: Check last 2 → 1 words for a known CITY ──────────────────────
  for (let len = Math.min(2, words.length); len >= 1; len--) {
    const candidate = words.slice(-len).join(" ");
    const matched = KNOWN_CITIES.find(c => c === candidate);
    if (matched) {
      city = toTitleCase(matched);
      productWords = words.slice(0, -len);
      if (productWords.length) {
        return {
          product: productWords.join(" ").trim(),
          city,
          area: null
        };
      }
      break;
    }
  }

  // ── Step 2: Check last 3 → 1 words for a known SUBURB/AREA ───────────────
  for (let len = Math.min(3, words.length); len >= 1; len--) {
    const candidate = words.slice(-len).join(" ");
    const mappedCity = SUBURB_TO_CITY[candidate];
    if (mappedCity) {
      city = mappedCity;
      area = toTitleCase(candidate);
      productWords = words.slice(0, -len);
      if (productWords.length) {
        return {
          product: productWords.join(" ").trim(),
          city,
          area
        };
      }
      break;
    }
  }

  return {
    product: normalizedQuery,
    city: null,
    area: null
  };
}