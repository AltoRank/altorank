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

/** Stands beside a listing's name and names nothing: "shop all", "our products", "loja online", "boutique en ligne". */
export const LISTING_EXTRAS: ReadonlySet<string> = new Set([
  "all", "online", "ligne", "linea", "our", "browse",
  "tutti", "tutte", "nostri", "nostro", "nostra", "nostre", "todos", "todas", "nuestros", "nuestro", "nuestra", "nuestras",
  "tous", "toutes", "nos", "notre", "alle", "unsere", "unser", "unserem", "unseren", "tum", "nossos", "nossas", "nosso", "nossa", "onze",
]);

/** Every word a shop's listings are named with, and no product. */
export const LISTING_WORDS: ReadonlySet<string> = new Set([...LISTING_NOUNS, ...LISTING_EXTRAS]);

/** "Of", between a listing and what is in it: "range of teas", "catálogo de chás", "Sortiment an Tees". */
export const LISTING_OF: ReadonlySet<string> = new Set([
  "of", "di", "del", "dell", "della", "dello", "dei", "degli", "delle", "de", "d", "du", "des", "do", "da", "dos", "das", "von", "an", "van", "aan",
]);

/** Words of one or two letters that name nothing in an address: `/i-nostri-prodotti`, `/os-nossos-produtos`. `/shop-tv` is of televisions. */
export const SHORT_WORDS: ReadonlySet<string> = new Set([
  "a", "of", "by", "to", "in", "i", "il", "lo", "la", "le", "di", "da", "el", "de", "en", "un", "du", "o", "os", "as", "um", "do", "em", "im",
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

/**
 * A listing that says it has nothing on it: "No products were found", "Nenhum
 * produto encontrado", "Es wurden keine Produkte gefunden". Not "aucun produit
 * chimique". Read on folded text.
 */
export const NO_PRODUCTS = new RegExp(
  `(?<![\\p{L}\\p{N}.,])(?:${[
    "(?:no|0|nessun|aucun|ningun|nenhum|keine|geen|pas de) (?:products?|items?|prodott[oi]|articol[oi]|produits?|articles?|productos?|articulos?|produtos?|artigos?|produkte|artikel|producten|urun)",
    "(?:non ci sono|non sono stati trovati|no hay|no se encontraron|no se han encontrado|nao ha|nao existem|nao foram encontrados) (?:prodotti|articoli|productos|articulos|produtos|artigos)",
    "(?:can['’]?t|cannot|could not) find (?:any )?products",
    "urun(?:ler)? (?:bulunamadi|yok)",
  ].join("|")})(?! (?:chimi|quimi|chem|anim|test))(?!\\p{L})`, "gu");

/** Currencies written in letters beside an amount; the rest have a sign. */
const CURRENCIES = [
  "EUR", "USD", "GBP", "CHF", "TRY", "TL", "BRL", "PLN", "zł", "SEK", "NOK", "DKK", "kr", "CZK", "Kč", "HUF", "Ft", "RON", "lei",
  "INR", "Rs", "PKR", "ZAR", "R", "S\\/", "RM", "Rp", "KSh", "MAD", "DH", "AED", "SAR", "ر\\.س", "د\\.إ",
].join("|");

/** An amount of money as a shop writes it: "12,90 €", "$8", "249 TL", "CHF 15", "Rs. 499". Not "$1.2M saved". */
export const PRICE = new RegExp(`(?:\\p{Sc}|(?<!\\p{L})(?:${CURRENCIES})\\.?)\\s?\\d(?![\\d.,]*(?:[kKmMbB]|bn|mn)(?!\\p{L}))|\\d\\s?(?:\\p{Sc}|(?:${CURRENCIES})(?!\\p{L}))`, "u");
