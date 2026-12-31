// ---------------------------------------------------------------------------
// The words that say a text is about health
// ---------------------------------------------------------------------------
//
// A shop's first article tied its products to named illnesses, and its topic
// was never read as a health one: the locale contract's lists knew
// professions and symptoms, not what people take or put on their skin, and
// they do not cover Portuguese.
//
// Read by lib/content/trust.ts (is this a health topic), by
// lib/content/generate.ts (does a draft nobody could read for health claims
// need a person) and by lib/content/health-claims.ts, for a line its model
// passed over. Which lines make a claim is otherwise the model's to say.
//
// Regex fragments over folded text (lower case, no marks), like the locale
// contract's `sensitiveTerms`, matched as whole words. Portuguese is here
// although the contract does not describe it: a draft in it is still a draft
// a reader may act on.

import { foldCase, foldMarks, resolveLocale } from "@/lib/i18n/locale";

export interface HealthWords {
  /** What people take or put on their body for their health. One of these makes the topic a health one. */
  remedies: string[];
  /** Professions and symptoms, where the locale contract has no list of them that fits. */
  field?: string[];
  /** Illnesses and complaints with a name. */
  illnesses: string[];
}

/** The fragments of a list, separated by semicolons. */
const words = (t: TemplateStringsArray): string[] =>
  t.raw[0].split(";").map((w) => w.trim().replace(/\s+/g, " ")).filter(Boolean);

export const HEALTH_WORDS: Record<"en" | "it" | "es" | "fr" | "de" | "tr" | "pt", HealthWords> = {
  en: {
    remedies: words`essential oils?; aromatherap\p{L}*; (?:dietary|food|nutritional|herbal|health|sports?) supplements?; supplements; multivitamins?;
      vitamins(?! (?:vs\.?|versus|or|and) painkillers); herbal (?:remed(?:y|ies)|medicines?); medicinal (?:plants?|herbs?); natural remed(?:y|ies); homo?eopath\p{L}*;
      naturopath\p{L}*; phytotherap\p{L}*; probiotics?; cbd (?:oils?|drops|capsules?)|cbd; melatonin; creatine`,
    illnesses: words`insomnia; anxiety; depression; panic attacks?; migraines?; headaches?; bronchitis; asthma\p{L}*; sinusitis; pneumonia;
      tonsillitis; sore throats?; coughs?; (?:common|head) colds?|colds? (?:and|or) (?:the )?flu; flu|influenza; fevers?;
      (?:nasal|chest|sinus) congestion|(?:blocked|stuffy) nose; hay fever; allerg(?:y|ies);
      (?:minor|superficial|mild|small|light|skin|degree) burns?|burns? (?:and|or) (?:cuts|scalds|scars|wounds|bites)|(?:cuts|wounds|bites|scalds)(?:,| and| or) burns?|sunburns?|scalds?;
      wounds?; eczema; psoriasis; acne; dermatitis; rosacea; dandruff; (?:diaper|nappy) rash(?:es)?; rash(?:es)?; colic(?:ky)?; toothaches?; kidney stones?; endometriosis;
      athlete['’]?s foot|fungal (?:infections?|nails?)|nail fungus|ringworm; infections?; inflammations?; (?:osteo)?arthritis; rheumatism;
      tend[io]n(?:itis|opath(?:y|ies)); sciatica; (?:back|neck|joint|muscle|knee|shoulder|hip|menstrual|period|chronic|nerve) pains?; cramps?;
      diabetes; hypertension|high blood pressure; high cholesterol; heart (?:disease|attacks?|failure); ana?emia; cancers?|tumou?rs?; dementia;
      alzheimer\p{L}*; parkinson\p{L}*; epilep\p{L}*; adhd; autism; obesity; constipation; diarrh\p{L}*; indigestion|heartburn|acid reflux; gastritis;
      irritable bowel(?: syndrome)?|ibs; nausea; cystitis|urinary tract infections?; candida|thrush; herpes|cold sores?; osteoporosis; fibromyalgia;
      gout; varicose veins?; ha?emorrhoids?; (?:hypo|hyper)thyroid\p{L}*; sleep apno?ea; hair loss|alopecia`,
  },
  it: {
    remedies: words`oli[oi]? essenzial[ei]; aromaterap\p{L}*; integrator[ei] alimentar[ei]; integratori; multivitaminic\p{L}*; vitamine;
      (?:piante|erbe) (?:officinali|medicinali); erborister\p{L}*; rimed(?:io|i) natural[ei]; omeopat\p{L}*; naturopat\p{L}*; fitoterap\p{L}*;
      probiotic\p{L}*; olio (?:di |al )?cbd|cbd; melatonina; creatina`,
    illnesses: words`insonnia; ansia; depression[ei]; attacc(?:o|hi) di panico; emicrani[ae]; mal di testa|cefale[ae]; bronchit[ei]; asma; sinusit[ei]; rinit[ei];
      polmonit[ei]; tonsillit[ei]; mal di gola; toss[ei]; raffreddor[ei]; influenza stagionale|sintomi influenzali|(?:raffreddor[ei]|febbre|tosse) (?:e|o|ed) influenza;
      febbr[ei]; congestion[ei] nasal[ei]|naso chiuso; allergi[ae]; ustion[ei]|scottatur[ae]|bruciatur[ae]; ferit[ae]; eczem[ai]; psoriasi; acne; dermatit[ei];
      rosacea; forfora; micos[ei]|onicomicosi|piede d['’]atleta; infezion[ei]; infiammazion[ei]; artrit[ei]|artros[ei]; reumatism[oi]; tendinit[ei];
      sciatica|sciatalgia; mal di schiena|dolor[ei] (?:muscolar[ei]|articolar[ei]|cervical[ei]|lombar[ei]|mestrual[ei]|cronic[oi]|al(?:la|le)? (?:schiena|collo|ginocchi[oa]|spall[ae]));
      cramp[oi]; diabet\p{L}*; ipertension[ei]|pressione alta; colesterolo alto; malatti[ae] (?:cardi\p{L}*|cronic\p{L}*|respiratori\p{L}*|della pelle); anemi[ae];
      cancro|tumor[ei]; demenza; alzheimer; parkinson; epiless\p{L}*; autismo; obesita; stitichezza|stipsi; diarrea;
      indigestione|bruciore di stomaco|acidita di stomaco|reflusso; gastrit[ei]; colon irritabile; nausea; cistit[ei]; candidosi|candida albicans; herpes; osteoporosi;
      fibromialgia; gotta; colic(?:a|he); mal di denti; calcoli renali; endometriosi; vene varicose|varici; emorroidi; (?:ipo|iper)tiroidismo; apnee? (?:notturn[ae]|del sonno); caduta dei capelli|alopecia`,
  },
  es: {
    remedies: words`aceites? esencial(?:es)?; aromaterap\p{L}*; (?:suplementos?|complementos?) (?:alimenticios?|nutricional(?:es)?|deportivos?); suplementos;
      multivitamin\p{L}*; vitaminas; (?:plantas|hierbas) medicinales; herbolari\p{L}*|herborister\p{L}*; remedios? (?:natural(?:es)?|caseros?); homeopat\p{L}*;
      naturopat\p{L}*; fitoterap\p{L}*; probiotic\p{L}*; aceites? (?:de )?cbd|cbd; melatonina; creatina`,
    illnesses: words`insomnio; ansiedad; depresi(?:on|ones); ataques? de panico; migranas?|jaquecas?; dolor(?:es)? de cabeza|cefaleas?; bronquitis; asma; sinusitis; rinitis;
      neumonias?; amigdalitis; dolor(?:es)? de garganta; tos; resfriados?|catarros?|constipados?; gripes?; fiebres?; congestion nasal|nariz (?:tapada|congestionada);
      alergias?; quemaduras?; heridas?; ecc?zemas?|eccemas?; psoriasis; acne; dermatitis; rosacea; caspa;
      micosis|pie de atleta|hongos en (?:las? |los? )?(?:unas?|pies?|piel); infeccion(?:es)?; inflamacion(?:es)?; artritis|artrosis; reuma(?:tismo)?; tendinitis; ciatica;
      dolor(?:es)? (?:muscular(?:es)?|articular(?:es)?|lumbar(?:es)?|cervical(?:es)?|menstrual(?:es)?|cronicos?|de (?:espalda|cuello|rodillas?|hombros?|articulaciones|regla));
      calambres?; diabet\p{L}*; hipertension|tension alta|presion (?:arterial )?alta; colesterol alto;
      enfermedad(?:es)? (?:cardi\p{L}*|cronic\p{L}*|respiratori\p{L}*|de la piel); anemia; cancer(?:es)?|tumor(?:es)?; demencia; alzheimer; parkinson; epilep\p{L}*; autismo;
      obesidad; estrenimiento; diarreas?; indigestion|acidez (?:de estomago|estomacal)|ardor de estomago|reflujo; gastritis; (?:colon|intestino) irritable; nauseas?;
      cistitis|infeccion(?:es)? de orina; candidiasis|candida albicans; herpes; osteoporosis; fibromialgia; colicos?; dolor(?:es)? de muelas; (?:piedras|calculos) (?:renales|en (?:el|los) rinon(?:es)?); endometriosis; varices; hemorroides|almorranas; (?:hipo|hiper)tiroidismo;
      apneas?(?: del sueno)?; caida del (?:cabello|pelo)|alopecia`,
  },
  fr: {
    remedies: words`huiles? essentielles?; aromatherap\p{L}*; complements? (?:alimentaires?|nutritionnels?); multivitamin\p{L}*; vitamines; plantes medicinales; herborister\p{L}*;
      remedes? (?:naturels?|de grand-mere); homeopath\p{L}*; naturopath\p{L}*; phytotherap\p{L}*; probiotiques?; huiles? (?:de |au )?cbd|cbd; melatonine; creatine`,
    illnesses: words`insomnies?; anxiete; depressions?; attaques? de panique; migraines?; (?:maux|mal) de tete|cephalees?; bronchites?; asthm\p{L}*; sinusites?; rhinites?; pneumonies?;
      angines?; (?:maux|mal) de gorge; toux; rhumes?; grippes?|etats? grippa(?:l|ux); fievres?; congestion nasale|nez (?:bouche|congestionne); allergies?;
      brulures?; plaies?|blessures?; eczemas?; psoriasis; acne; dermatites?; rosacee|couperose; pellicules; mycoses?|pied d['’]athlete; infections?; inflammations?;
      arthrites?|arthroses?; rhumatismes?; tendinites?; sciatiques?;
      (?:mal|maux) de dos|douleurs? (?:musculaires?|articulaires?|lombaires?|cervicales?|menstruelles?|chroniques?|aux? (?:dos|genoux?|epaules?|articulations)); crampes?;
      diabet\p{L}*; hypertension; cholesterol eleve|exces de cholesterol; maladies? (?:cardi\p{L}*|chroniques?|respiratoires?|de (?:la )?peau); anemies?; cancers?|tumeurs?;
      demence; alzheimer; parkinson; epilep\p{L}*; autisme; obesite; constipation; diarrhees?; indigestions?|brulures? d['’]estomac|reflux|aigreurs?; gastrites?;
      (?:colon|intestin) irritable; nausees?; cystites?|infections? urinaires?; candidoses?|candida; herpes; osteoporose; fibromyalgie; crises? de goutte; coliques?; (?:mal|maux|rages?) de dents; calculs? rena(?:l|ux); endometriose; varices; hemorroides;
      (?:hypo|hyper)thyroidie; apnees? du sommeil; (?:chute|perte) (?:de|des) cheveux|alopecie`,
  },
  de: {
    remedies: words`atherische\p{L}? ol\p{L}*; aromatherap\p{L}*; nahrungserganzung\p{L}*; supplemente?; multivitamin\p{L}*; vitamine; vitaminpraparat\p{L}*;
      heilpflanz\p{L}*|heilkraut\p{L}*; naturheil\p{L}*; hausmittel\p{L}*; homoopath\p{L}*; phytotherap\p{L}*; probiotik\p{L}*; cbd[- ](?:ol|tropfen|kapseln)|cbd; melatonin; [ck]reatin`,
    illnesses: words`schlaflosigkeit|schlafstorung\p{L}*|insomnie; angststorung\p{L}*|angstzustand\p{L}*; depression\p{L}*; panikattacken?; migrane\p{L}*; kopfschmerz\p{L}*; bronchitis;
      asthma\p{L}*; sinusitis|nebenhohlenentzundung\p{L}*; lungenentzundung\p{L}*; mandelentzundung\p{L}*; halsschmerz\p{L}*; husten; erkaltung\p{L}*|schnupfen; grippe\p{L}*; fieber;
      verstopfte nase; allergien?|heuschnupfen; (?:leichte\p{L}?|oberflachliche\p{L}?) verbrennung\p{L}*|hautverbrennung\p{L}*|brandwunde\p{L}*|sonnenbrand; wunden?; ekzem\p{L}*|neurodermitis;
      schuppenflechte|psoriasis; akne; dermatitis; rosa[cz]ea; kopfschuppen; (?:fuss|nagel|haut)pilz\p{L}*|pilzinfektion\p{L}*; infektion\p{L}*; entzundung\p{L}*; arthritis|arthrose; rheuma\p{L}*;
      sehnenentzundung\p{L}*|tendinitis; ischias\p{L}*; (?:rucken|nacken|gelenk|muskel|knie|schulter|regel|menstruations|unterleibs)schmerz\p{L}*; (?:muskel)?krampfe?n?; diabet\p{L}*; bluthochdruck;
      hypertonie; hohe\p{L}? cholesterin\p{L}*; herz(?:erkrankung|krankheit)\p{L}*; anamie|blutarmut; krebs\p{L}*|tumor\p{L}*; demenz; alzheimer; parkinson; epilep\p{L}*; adhs; autismus; adipositas|fettleibigkeit;
      chronische verstopfung|verstopfung bei \p{L}+|darmtragheit; durchfall\p{L}*; sodbrennen|verdauungsstorung\p{L}*; gastritis|magenschleimhautentzundung\p{L}*; reizdarm\p{L}*; ubelkeit; blasenentzundung\p{L}*; candida|candidose; herpes;
      osteoporose; fibromyalgie; gicht; kolik\p{L}*; zahnschmerz\p{L}*; nierenstein\p{L}*; endometriose; krampfadern?; hamorrhoiden; schilddrusen(?:unter|uber)funktion; schlafapnoe; haarausfall`,
  },
  tr: {
    remedies: words`(?:ucucu|esansiyel) yag\p{L}*; aromaterapi\p{L}*; (?:gida|besin) takviye\p{L}*; takviye edici gida\p{L}*; multivitamin\p{L}*; vitaminler\p{L}*; (?:sifali|tibbi) (?:bitki|ot)\p{L}*;
      bitkisel (?:tedavi|ilac|takviye)\p{L}*; homeopat\p{L}*; fitoterapi\p{L}*; probiyotik\p{L}*; cbd yag\p{L}*|cbd; melatonin\p{L}*; kreatin\p{L}*`,
    illnesses: words`uykusuzlu\p{L}*; anksiyete\p{L}*|kaygi bozuklu\p{L}*; depresyon\p{L}*; panik atak\p{L}*; migren\p{L}*; bas agri\p{L}*; bronsit\p{L}*; astim\p{L}*; sinuzit\p{L}*; zaturre\p{L}*;
      bademcik\p{L}*; bogaz agri\p{L}*; oksuru\p{L}*; soguk alginli\p{L}*|nezle\p{L}*; grip|gribi\p{L}*|gribe|gripte\p{L}*; yuksek ates\p{L}*; burun tikanikli\p{L}*; alerji\p{L}*; yani[kg]\p{L}*;
      yara|yaralar\p{L}*|yaraya|yarayi; egzama\p{L}*; sedef hastali\p{L}*; akne\p{L}*|sivilce\p{L}*; dermatit\p{L}*; gul hastali\p{L}*; kepeklenme\p{L}*;
      (?:ayak|tirnak|cilt) mantar\p{L}*|mantar enfeksiyon\p{L}*; enfeksiyon\p{L}*; iltiha[pb]\p{L}*; artrit\p{L}*|kireclenme\p{L}*; romatizma\p{L}*; tendinit\p{L}*; siyatik\p{L}*;
      (?:bel|sirt|boyun|eklem|kas|diz|omuz|adet) agri\p{L}*; kramp\p{L}*; diyabet\p{L}*|seker hastali\p{L}*; hipertansiyon\p{L}*|yuksek tansiyon\p{L}*; yuksek kolesterol\p{L}*; kalp hastali\p{L}*;
      anemi\p{L}*|kansizli\p{L}*; kanser\p{L}*|tumor\p{L}*; demans\p{L}*; alzheimer\p{L}*; parkinson\p{L}*; epileps\p{L}*; otizm\p{L}*; obezite\p{L}*; kabizli\p{L}*; ishal\p{L}*;
      hazimsizli\p{L}*|mide yanmas\p{L}*|reflu\p{L}*; gastrit\p{L}*; (?:mide )?bulanti\p{L}*; sistit\p{L}*|idrar yolu enfeksiyon\p{L}*; kandida\p{L}*; ucuk\p{L}*|herpes; osteoporoz\p{L}*|kemik erimesi\p{L}*;
      fibromiyalji\p{L}*; gut hastali\p{L}*; kolik\p{L}*; dis agri\p{L}*; bobrek tas\p{L}*; endometriozis\p{L}*; hemoroid\p{L}*|basur\p{L}*; hipotiroid\p{L}*; uyku apnesi\p{L}*; sac dokulme\p{L}*`,
  },
  pt: {
    remedies: words`oleos? essencia(?:l|is); aromaterap\p{L}*; suplementos? (?:alimentar(?:es)?|nutriciona(?:l|is)|desportivos?|esportivos?); suplementos; multivitamin\p{L}*; vitaminas;
      (?:plantas|ervas) medicinais; remedios? (?:natura(?:l|is)|caseiros?); homeopat\p{L}*; naturopat\p{L}*; fitoterap\p{L}*; probiotic\p{L}*; oleos? (?:de )?cbd|cbd; melatonina; creatina`,
    field: words`doencas?; gravidez; saude mental; nutricao; cirurg\p{L}*; dentari\p{L}*; vacina\p{L}*; les(?:ao|oes)`,
    illnesses: words`insonias?; ansiedade; depress(?:ao|oes); ataques? de panico; enxaquecas?; dor(?:es)? de cabeca|cefaleias?; bronquites?; asma; sinusites?; rinites?; pneumonias?; amigdalites?;
      dor(?:es)? de garganta; tosses?; constipac(?:ao|oes)|resfriados?; gripes?; febres?; congest(?:ao|oes) nasa(?:l|is)|nariz entupido; alergias?; queimaduras?; feridas?; eczemas?; psoriase; acne;
      dermatites?; rosacea; caspa; micoses?|pe de atleta|fungos? n[ao]s? (?:unhas?|pes?|pele); infecc?(?:ao|oes); inflamac(?:ao|oes); artrites?|artroses?; reumatismo; tendinites?; ciatica;
      dor(?:es)? (?:muscular(?:es)?|articular(?:es)?|lombar(?:es)?|cervica(?:l|is)|menstrua(?:l|is)|cronicas?|n[ao]s? (?:costas|pescoco|joelhos?|ombros?|articulacoes)); cai[mb]?bras?; colicas?; dor(?:es)? de dentes?; (?:pedras?|calculos?) (?:rena(?:l|is)|n[oa]s? ri(?:m|ns)); endometriose; diabet\p{L}*;
      hipertensao|(?:tensao|pressao) (?:arterial )?alta; colesterol alto; doencas? (?:cardi\p{L}*|cronic\p{L}*|respiratori\p{L}*|(?:da|de) pele); anemia; cancro|cancer|tumor(?:es)?; demencia; alzheimer;
      parkinson; epilep\p{L}*; autismo; obesidade; prisao de ventre|obstipacao; diarreia; indigestao|azia|refluxo; gastrites?; intestino irritavel; nauseas?|enjoos?; cistites?|infecc?oes urinarias;
      candidiase|candida albicans; herpes; osteoporose; fibromialgia; varizes; hemorroid(?:a|as|es); (?:hipo|hiper)tir(?:e?oid)ismo; apneia(?: do sono)?; queda de? ?(?:cabelo|capilar)|alopecia`,
  },
};

export type HealthLanguage = keyof typeof HEALTH_WORDS;

/**
 * Of the illnesses above, the ones whose name says nothing else: one of these
 * in a topic makes it a health one. "Headache", "fever", "infection" and
 * "depression" are also said of taxes, football, computers and the economy,
 * and Parkinson has a law: they count next to a remedy. Every language's in
 * one list, so a word is looked for on the topic's own list first: "asma" is
 * asthma in three languages and a hanging lamp in Turkish.
 */
export const DIAGNOSES: readonly string[] = words`insomni\p{L}*|insonn?ia|schlaflosigkeit|uykusuzluk\p{L}*; migraines?|migranas?|migrane|migren\p{L}*|emicrani[ae]|enxaquecas?;
  asthma\p{L}*|asma|asthme|astim\p{L}*; bronchit\p{L}*|bronquit\p{L}*|bronsit\p{L}*; sinusit\p{L}*|sinuzit\p{L}*; pneumoni[ae]|neumonia|polmonite|lungenentzundung|zaturre;
  tonsillit\p{L}*|am[iy]gdalit\p{L}*|mandelentzundung; eczema\p{L}*|eccemas?|ekzem\p{L}*|egzama\p{L}*|neurodermitis; psoria\p{L}*|schuppenflechte|sedef hastalig\p{L}*;
  dermatit\p{L}*; (?:diaper|nappy) rash(?:es)?; (?:osteo)?arth?rit\p{L}*|arth?ros[eio]s?; fibrom[iy]\p{L}*; tendinit\p{L}*|tendonitis; sciatica|sciatique|ciatica|ischias|siyatik;
  diabet\p{L}*|diyabet\p{L}*; hypertension|hypertonie|ipertensione|hipertension|hipertensao|hipertansiyon; osteopor\p{L}*; gastrit\p{L}*; cystit\p{L}*|cistit\p{L}*|sistit;
  ha?emorr?h?oid\p{L}*|emorroid\p{L}*|hamorrhoid\p{L}*; endometrio\p{L}*; alzheimer\p{L}*; epilep\p{L}*; colic(?:ky|he|as?|os?)?|coliques?|kolik\p{L}*`;

/**
 * Lists as one, in the given languages (every one by default). Phrases first:
 * with every language joined, one's "suplementos" would otherwise match
 * before another's "suplementos alimentares".
 */
export function healthTerms(fields: ReadonlyArray<keyof HealthWords>, codes?: readonly string[]): string[] {
  return (Object.keys(HEALTH_WORDS) as HealthLanguage[])
    .filter((c) => !codes || codes.includes(c))
    .flatMap((c) => fields.flatMap((f) => HEALTH_WORDS[c][f] ?? []))
    .sort((a, b) => Number(b.includes(" ")) - Number(a.includes(" ")));
}

/** Two people to be careful for, whatever the article is about. */
const PREGNANCY: readonly string[] = words`pregnan\p{L}*; breast-?feed\p{L}*; gravidanza|incinta; allattament\p{L}*; embaraz\p{L}*; lactancia; grossesse|enceintes?; allaitement;
  schwanger\p{L}*; stillzeit; hamile\p{L}*|gebelik\p{L}*; emzir\p{L}*; gravidez|gravidas?; amamenta\p{L}*`;

const PATTERNS = new Map<string, RegExp>();

/** The words of a list a text uses, folded. `key` names the list. */
function wordsIn(text: string, key: string, list: () => readonly string[]): string[] {
  const pattern = PATTERNS.get(key) ?? new RegExp(`(?<![\\p{L}\\p{N}])(?:${list().join("|")})(?![\\p{L}\\p{N}])`, "gu");
  PATTERNS.set(key, pattern);
  return [...foldMarks(foldCase(text)).replace(/\s+/g, " ").matchAll(pattern)].map((m) => m[0]);
}

/** Whether there are lists for a language. */
export const hasHealthWords = (language: string | null | undefined): boolean => resolveLocale(language).code in HEALTH_WORDS;

/**
 * Whether a text names something people take for their health, an illness or a
 * pregnancy, in this language or in English, which is what a claim is about.
 * Not for a dentist among the clients of a web agency. True in a language with
 * no list of its own, where nothing here can say that it does not.
 */
export function namesHealth(text: string, language: string | null | undefined): boolean {
  const { code } = resolveLocale(language);
  return !hasHealthWords(language) || wordsIn(text, `named ${code}`, () => [...healthTerms(["remedies", "illnesses"], [code, "en"]), ...PREGNANCY]).length > 0;
}

/** The illnesses a text names, by its own language's list alone: English "gout" is French for taste. None in a language with no list. */
export function illnessesNamed(text: string, language: string | null | undefined): string[] {
  const { code } = resolveLocale(language);
  return hasHealthWords(language) ? wordsIn(text, `illness ${code}`, () => healthTerms(["illnesses"], [code])) : [];
}

/**
 * Whether the title of someone else's video names an illness, in its
 * article's language or in English, which many are in. English writes no
 * marks, so a word with one is not English: "goût" is not gout.
 */
export const titleNamesIllness = (title: string, language: string | null | undefined): boolean =>
  illnessesNamed(title, language).length > 0 || illnessesNamed(title.normalize("NFC").replace(/\p{L}*[^\P{L}A-Za-z]\p{L}*/gu, " "), "en").length > 0;

/** What a line says that points at the table under it, in any of those languages: "The table below", "Ecco un confronto". */
const DOWN: readonly string[] = words`tab(?:le|la|lo|ela|ella|elle|leau)\p{L}{0,4}; below|following|here; sotto|seguent[ei]|seguito|ecco; abajo|siguientes?|continuacion|aqui; dessous|suivante?s?|voici;
  unten|folgende?[nrs]?; asagida\p{L}*|iste; abaixo|seguintes?|eis`;

/** Whether a line may point at the table under it. True in a language with no list of its own. */
export const pointsDown = (text: string, language: string | null | undefined): boolean => !hasHealthWords(language) || wordsIn(text, "down", () => DOWN).length > 0;
