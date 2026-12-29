// ---------------------------------------------------------------------------
// The words a shop uses for the pages that list what it sells
// ---------------------------------------------------------------------------
//
// A shop's addresses and titles are built from a small vocabulary that names
// no product: `/catalogo/chas`, `/product-category/teas`, "Shop all". The
// check that a link's text describes the page it opens
// (lib/content/link-text.ts), and the one that a shop has the products a topic
// is about (lib/onboarding/shop-stock.ts), tell those words from the ones that
// say what is sold.
//
// Folded (lower case, no marks), in the languages the site read recognises
// pages in (lib/audit/site-extract.ts ROLE_LANGUAGES). A word missing here is
// read as the name of something sold, so a general page can look specific and
// is then left as it is: these lists only ever add a check.

/** Names a listing of things on sale: "tea catalogue", "gamma di tè", "loja de chás". */
export const LISTING_NOUNS: ReadonlySet<string> = new Set([
  // en
  "shop", "shops", "store", "stores", "catalog", "catalogs", "catalogue", "catalogues", "product", "products",
  "collection", "collections", "category", "categories", "range", "ranges", "department", "departments", "assortment", "selection", "selections",
  // it
  "negozio", "catalogo", "cataloghi", "prodotto", "prodotti", "categoria", "categorie", "collezione", "collezioni", "gamma", "assortimento", "selezione", "selezioni",
  // es
  "tienda", "tiendas", "producto", "productos", "categorias", "coleccion", "colecciones", "gama", "seleccion", "selecciones",
  // fr
  "boutique", "boutiques", "magasin", "produit", "produits", "gamme", "gammes",
  // de
  "laden", "katalog", "kataloge", "produkt", "produkte", "kategorie", "kategorien", "kollektion", "kollektionen", "sortiment", "auswahl",
  // tr, and as what is sold comes before it: "çay ürünleri"
  "magaza", "magazasi", "magazamiz", "urun", "urunler", "urunleri", "urunlerimiz", "kategori", "kategorisi", "kategoriler", "koleksiyon", "koleksiyonu", "koleksiyonumuz", "katalogu", "katalogumuz", "secki", "seckisi",
  // pt
  "loja", "lojas", "produto", "produtos", "colecao", "colecoes", "selecao", "selecoes",
  // nl
  "winkel", "webshop", "webwinkel", "catalogus", "producten", "categorieen", "collectie", "collecties", "assortiment", "selectie", "aanbod",
]);

/** The Dutch ones that name what is in them with no "of": "ons assortiment wandlampen". In no other language: "shop wall lamps" says what to do. */
export const LISTING_THEN_SUBJECT: ReadonlySet<string> = new Set(["catalogus", "collectie", "collecties", "assortiment", "selectie", "aanbod"]);

/** Stands beside a listing's name and names nothing: "shop all", "our products", "loja online", "boutique en ligne". */
export const LISTING_EXTRAS: ReadonlySet<string> = new Set([
  "all", "online", "ligne", "linea", "our", "browse",
  "tutti", "tutte", "nostri", "nostro", "nostra", "nostre", "todos", "todas", "nuestros", "nuestro", "nuestra", "nuestras",
  "tous", "toutes", "nos", "notre", "alle", "unsere", "unser", "unserem", "unseren", "tum", "nossos", "nossas", "nosso", "nossa", "onze", "ons",
]);

/** Every word a shop's listings are named with, and no product. */
export const LISTING_WORDS: ReadonlySet<string> = new Set([...LISTING_NOUNS, ...LISTING_EXTRAS]);

/** "Of", between a listing and what is in it: "range of teas", "catálogo de chás", "Sortiment an Tees". */
export const LISTING_OF: ReadonlySet<string> = new Set([
  "of", "di", "del", "dell", "della", "dello", "dei", "degli", "delle", "de", "d", "du", "des", "do", "da", "dos", "das", "von", "an", "van", "aan",
]);

/** Languages that say what a thing is last, "carpet cleaner", and first, "olio d'oliva". */
export const NOUN_LAST: ReadonlySet<string> = new Set(["en", "de", "nl", "tr", "sv", "da", "no", "nb"]);
export const NOUN_FIRST: ReadonlySet<string> = new Set(["it", "es", "fr", "pt", "ca", "gl", "ro"]);

/** Words whose name goes on with one letter, whatever follows: "vitamin E capsules". Not "vitamina", as "e" is then "and". */
export const LETTERED: ReadonlySet<string> = new Set(["vitamin"]);

/** French tea without its accent is "the", in the lists of words that name nothing. Its plural is not. */
export const LOST_IN_FOLDING = /(?<!\p{L})thé(?!\p{L})/giu;

/** Words of one or two letters that name nothing in an address: `/i-nostri-prodotti`, `/os-nossos-produtos`. `/shop-tv` is of televisions. */
export const SHORT_WORDS: ReadonlySet<string> = new Set([
  "a", "of", "by", "to", "in", "i", "il", "lo", "la", "le", "di", "da", "el", "de", "en", "un", "du", "o", "os", "as", "um", "do", "em", "im",
]);

/** An article at the front of a name, which the grammar round it may swallow: "A Loja Verde", "na Loja Verde". */
export const ARTICLES: ReadonlySet<string> = new Set([
  "the", "a", "an", "il", "lo", "la", "l", "i", "gli", "le", "un", "uno", "una", "el", "los", "las", "les", "une",
  "der", "die", "das", "ein", "eine", "o", "os", "as", "um", "uma", "de", "het", "een",
]);

/** The path segment one product's page sits under: `/product/x`, `/produto/x`. */
export const PRODUCT_SEGMENTS: ReadonlySet<string> = new Set([
  "product", "products", "product-page", "dp", "prodotto", "prodotti", "producto", "productos", "produit", "produits",
  "produkt", "produkte", "urun", "urunler", "produto", "produtos",
]);

/**
 * The same, only after the shop's own segment: `/shop/p/x`, `/store/item/x`.
 * On their own, sites also keep their posts under these.
 */
export const ITEM_SEGMENTS: ReadonlySet<string> = new Set(["p", "item", "artikel"]);

/** Function words of three letters or more, which name nothing. */
export const FUNCTION_WORDS: ReadonlySet<string> = new Set([
  // en
  "the", "and", "for", "with", "from", "your", "you", "are", "can", "does", "how", "what", "which", "who", "why", "when",
  "where", "into", "that", "this", "these", "those", "than", "then", "its", "not", "without", "near", "versus",
  // it
  "gli", "una", "uno", "del", "dell", "della", "dello", "dei", "degli", "delle", "dal", "dall", "dalla", "nel", "nell", "nella", "sul", "sull", "sulla", "per",
  "con", "che", "chi", "come", "cosa", "quale", "quali", "quando", "dove", "senza", "sono", "alla", "alle", "agli",
  // es
  "los", "las", "unos", "unas", "para", "por", "que", "como", "cual", "cuales", "cuando", "donde", "sin", "sobre", "son", "este", "esta",
  // fr
  "les", "des", "une", "aux", "dans", "pour", "avec", "sans", "sur", "par", "est", "sont", "qui", "quoi", "quel", "quelle",
  "quels", "quelles", "comment", "quand", "votre", "vos",
  // de
  "der", "die", "das", "den", "dem", "ein", "eine", "einen", "einer", "und", "oder", "fur", "fuer", "mit", "von", "vom", "zum", "zur",
  "aus", "bei", "auf", "ohne", "ist", "sind", "wie", "was", "welche", "welcher", "welches", "wann", "ihre", "ihr",
  // tr
  "icin", "ile", "veya", "nasil", "nedir", "hangi", "bir", "gibi", "olan",
  // pt
  "dos", "das", "uma", "uns", "umas", "aos", "nas", "pelo", "pela", "com", "sem", "sao", "qual", "quais", "quando", "onde", "seu", "sua",
  // nl
  "het", "een", "van", "voor", "met", "naar", "zonder", "zijn", "welke", "hoe", "wat",
]);

/** Words that join two names: "chás e infusões", "Tees und Kerzen". Not "en", Dutch for "and": "chaussettes en laine" are not wool. */
export const NAME_JOINS: ReadonlySet<string> = new Set(["and", "or", "e", "ed", "o", "y", "et", "ou", "und", "oder", "ve", "veya"]);

/** Words before what a thing is for, made with or comes with: "suplementos para desporto", "teas with free delivery". */
export const NAME_ASIDES: ReadonlySet<string> = new Set([
  "for", "with", "without", "from", "in", "on", "per", "con", "senza", "para", "sin", "en",
  "pour", "avec", "sans", "fur", "fuer", "mit", "ohne", "com", "sem", "em", "voor", "met", "zonder",
]);

/** The same, after it: "uyku için magnezyum" is magnesium for sleep. */
export const POSTPOSITIONS: ReadonlySet<string> = new Set(["icin", "ile"]);

/**
 * Words that end the name of one thing on sale and start something else.
 * "De" and its kin do not: "manteiga de cacau" is one product.
 */
export const NAME_BREAKS: ReadonlySet<string> = new Set([...NAME_JOINS, ...NAME_ASIDES, ...POSTPOSITIONS, "of"]);

/** "Collection", "category": what a listing calls itself. */
const PLACE = "(?:collection|category|section|range|collezione|categoria|sezione|coleccion|seccion|categorie|rubrique|colecao|seccao|kollektion|kategorie|rubrik|collectie|koleksiyon|kategori)";
/** Where a sentence or its block ends. Not inside "vide-poches". */
const END = " ?(?:$|[\\n.,!:;…|]|[–-](?!\\p{L}))";
/** Said beside it, wherever: "currently", "leider". */
const NOW = `(?:${[
  "currently", "now", "right now", "still", "yet", "at the moment", "al momento", "attualmente", "ancora", "actualmente", "ahora", "por ahora", "todavia", "aun",
  "actuellement", "encore", "pour (?:le moment|l['’]instant)", "derzeit", "aktuell", "momentan", "noch", "momenteel", "nog", "atualmente", "ainda", "(?:de|no|neste) momento",
  "sadly", "purtroppo", "lamentablemente", "malheureusement", "leider", "helaas", "infelizmente",
].join("|")})`;
/**
 * What is said of products that are not there: "were found", "available", "in
 * this category". Not of the ones that are ("No products in this range contain
 * palm oil"), nor of what is not in them ("nessun prodotto chimico presente").
 */
const NOT_THERE = `(?=${END}| (?:[\\p{L}'’]{1,5} ){0,3}(?:${[
  "found", "available", "match\\p{L}*", "to (?:show|display|see|list)", "trovat\\p{L}", "disponib\\p{L}+", "present[ei]", "corrispond\\p{L}+",
  "encontrad\\p{L}+", "coincid\\p{L}+", "correspond\\p{L}*", "trouves?", "gefunden", "verfugbar", "vorhanden", "entsprechen", "disponive\\p{L}+", "gevonden", "beschikbaar",
].join("|")}|${NOW})(?!\\p{L})| (?:[\\p{L}'’]+ ){0,3}${PLACE}${END})`;

/**
 * A listing that says it has nothing on it: "No products were found", "Nenhum
 * produto encontrado", "Es wurden keine Produkte gefunden", "This collection
 * is empty". Not "a range of empty capsules", nor in Dutch "is leer", which is
 * leather. Read on folded text with a line for each block: "0 products" is all
 * of one, and not the "(0 products)" of a filter.
 */
export const NO_PRODUCTS = new RegExp(
  `(?:${[
    `(?<![\\p{L}\\p{N}])(?:no|nessun|aucun|ningun|nenhum|keine|geen|pas de) (?:matching )?(?:products?|items?|results?|prodott[oi]|articol[oi]|risultat[oi]|produits?|articles?|resultats?|productos?|articulos?|resultados?|produtos?|artigos?|produkte|artikel|ergebnisse|producten|resultaten)${NOT_THERE}`,
    `(?<!\\p{L})(?:non ci sono|non sono stati trovati|no hay|no se encontraron|no se han encontrado|nao ha|nao existem|nao foram encontrados) (?:prodotti|articoli|productos|articulos|produtos|artigos)${NOT_THERE}`,
    `(?<=^ ?|\\n ?)0 (?:products?|items?|prodotti|articoli|produits?|articles?|productos|articulos|produtos|artigos|produkte|artikel|producten|urun)(?=${END})`,
    "(?<!\\p{L})(?:can['’]?t|cannot|could not) find (?:any )?products",
    "(?<!\\p{L})urun(?:ler)? (?:bulunama|bulunmama|yok)",
    `(?<!\\p{L})${PLACE} (?:(?:(?:is|e|esta|est) (?:${NOW} )?)?(?:empty|leeg|vuota|vacia|vazia|vide)|ist (?:${NOW} )?leer|(?:su an )?bos)${END}`,
  ].join("|")})`, "gu");

/** Currencies written in letters beside an amount; the rest have a sign. */
const CURRENCIES = [
  "EUR", "USD", "GBP", "CHF", "TRY", "TL", "BRL", "PLN", "zł", "SEK", "NOK", "DKK", "kr", "CZK", "Kč", "HUF", "Ft", "RON", "lei",
  "INR", "Rs", "PKR", "ZAR", "R", "S\\/", "RM", "Rp", "KSh", "MAD", "DH", "AED", "SAR", "ر\\.س", "د\\.إ", "円",
].join("|");

/** An amount of money as a shop writes it: "12,90 €", "$8", "249 TL", "CHF 15", "Rs. 499", "129,-". Not "$1.2M saved", nor the "1.-" of a list. */
export const PRICE = new RegExp(`(?:\\p{Sc}|(?<!\\p{L})(?:${CURRENCIES})\\.?)\\s?\\d(?![\\d.,]*(?:[kKmMbB]|bn|mn)(?!\\p{L}))|\\d\\s?(?:\\p{Sc}|(?:${CURRENCIES})(?!\\p{L}))|\\d(?:,|\\d\\.)[-–](?![\\p{L}\\p{N}])`, "u");
