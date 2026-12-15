#!/usr/bin/env python3
"""
Build HSK 3.0 (Levels 1-3: 1,000 words, unique characters, French translations,
thematic categories & units, OpenMoji SVG illustrations, and HSK 1-3 example sentences).
"""

import json
import os
import re
import shutil
import time
import unicodedata
from collections import defaultdict
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import translators as ts

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / ".cache"
PUBLIC = ROOT / "public"
ILLUS_DIR = PUBLIC / "illustrations"
SRC_DATA = ROOT / "src" / "data"
OPENMOJI_JSON = ROOT / "node_modules" / "openmoji" / "data" / "openmoji.json"
OPENMOJI_SVG_DIR = ROOT / "node_modules" / "openmoji" / "color" / "svg"
SENTENCES_JSON = ROOT / "node_modules" / "hsk-sentences-audio" / "data" / "sentences.json"

CATEGORIES = [
    {"id": "greetings", "label": "Salutations & Bases", "short": "Salutations", "desc": "Politesse, pronoms, présentations et échanges essentiels"},
    {"id": "family", "label": "Famille & Personnes", "short": "Famille", "desc": "Membres de la famille, relations, âges et personnes"},
    {"id": "food", "label": "Manger & Boissons", "short": "Manger", "desc": "Aliments, boissons, restaurants, cuisine et saveurs"},
    {"id": "travel", "label": "Voyager & Transports", "short": "Voyager", "desc": "Transports, directions, lieux, météo et déplacements"},
    {"id": "time_numbers", "label": "Temps & Nombres", "short": "Temps", "desc": "Chiffres, dates, heures, saisons et fréquence"},
    {"id": "home", "label": "Maison & Quotidien", "short": "Quotidien", "desc": "Logement, objets usuels, vêtements et vie quotidienne"},
    {"id": "work_study", "label": "Études & Travail", "short": "Études", "desc": "École, langue chinoise, métiers, bureau et technologie"},
    {"id": "shopping", "label": "Shopping & Argent", "short": "Shopping", "desc": "Achats, prix, paiements, quantités et commerces"},
    {"id": "body_health", "label": "Corps, Santé & Émotions", "short": "Santé", "desc": "Corps humain, bien-être, médecine, sentiments et sports"},
    {"id": "actions", "label": "Actions courantes", "short": "Actions", "desc": "Verbes du quotidien pour agir, communiquer et se déplacer"},
    {"id": "descriptions", "label": "Qualités & Descriptions", "short": "Descriptions", "desc": "Adjectifs, couleurs, tailles, états et comparaisons"},
    {"id": "grammar", "label": "Mots-outils & Grammaire", "short": "Grammaire", "desc": "Particules, classificateurs, conjonctions et structures"},
]

TONE_MAP = {
    "ā": ("a", 1), "á": ("a", 2), "ǎ": ("a", 3), "à": ("a", 4),
    "ē": ("e", 1), "é": ("e", 2), "ě": ("e", 3), "è": ("e", 4),
    "ī": ("i", 1), "í": ("i", 2), "ǐ": ("i", 3), "ì": ("i", 4),
    "ō": ("o", 1), "ó": ("o", 2), "ǒ": ("o", 3), "ò": ("o", 4),
    "ū": ("u", 1), "ú": ("u", 2), "ǔ": ("u", 3), "ù": ("u", 4),
    "ǖ": ("v", 1), "ǘ": ("v", 2), "ǚ": ("v", 3), "ǜ": ("v", 4),
    "ü": ("v", 5),
}


def normalize_pinyin_key(py: str) -> str:
    py = py.lower().replace("'", " ").replace("-", " ").replace("v", "u:")
    out = []
    for ch in py:
        if ch in TONE_MAP:
            out.append(TONE_MAP[ch][0])
        elif ch.isalpha():
            out.append(ch)
    return "".join(out)


def normalize_pinyin_num(py: str) -> str:
    return re.sub(r"\s+", "", py.lower().replace("u:", "v"))


def clean_cfdict_defs(raw_defs: str) -> Tuple[str, List[str]]:
    parts = [p.strip() for p in raw_defs.split("/") if p.strip()]
    cleaned: List[str] = []
    for p in parts:
        if p.startswith("CL:") or p.startswith("(CL:"):
            continue
        if re.match(r"^\(nom de famille|nom de famille", p, re.I):
            continue
        if re.match(r"^(voir |variante de |ancienne variante|abrév\. de)", p, re.I):
            continue
        if re.search(r"\((?:argot|vulg|péj|injure|fam\.|archaïque|dialecte)", p, re.I):
            continue
        # Remove trailing CL:... inside segment
        p = re.sub(r"\s*\(?CL:[^)]*\)?", "", p).strip()
        p = re.sub(r"\s+", " ", p).strip(" ;,")
        if p and p not in cleaned:
            cleaned.append(p)
    if not cleaned:
        return "", []
    # Pick concise primary meanings (max 2-3 short clauses)
    primary_list = []
    for item in cleaned:
        if len(primary_list) >= 2:
            break
        if len(item) <= 48 or len(primary_list) == 0:
            primary_list.append(item)
    primary = ", ".join(primary_list)
    if len(primary) > 78:
        primary = cleaned[0][:75].rstrip(" ,;") + "..."
    return primary, cleaned[1:5]


def load_cfdict() -> Dict[str, List[Tuple[str, str]]]:
    cf: Dict[str, List[Tuple[str, str]]] = defaultdict(list)
    with open(CACHE / "cfdict.u8", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            m = re.match(r"^(\S+)\s+(\S+)\s+\[([^\]]+)\]\s+/(.+)/\s*$", line)
            if m:
                _trad, simp, py, defs = m.groups()
                cf[simp].append((py, defs))
    return cf


def lookup_cfdict(cf: Dict[str, List[Tuple[str, str]]], hanzi: str, pinyin_tone: str, pinyin_num: str = "") -> Tuple[str, List[str]]:
    candidates = cf.get(hanzi, [])
    if not candidates and hanzi.endswith("儿") and len(hanzi) > 1:
        candidates = cf.get(hanzi[:-1], [])
    if not candidates:
        return "", []

    # Score candidates: exact lowercase pinyin_num > tone-stripped pinyin > non-capitalized > any
    target_num = normalize_pinyin_num(pinyin_num) if pinyin_num else ""
    target_base = normalize_pinyin_key(pinyin_tone)

    scored = []
    for py, raw_defs in candidates:
        primary, alt = clean_cfdict_defs(raw_defs)
        if not primary:
            continue
        py_norm = normalize_pinyin_num(py)
        py_base = normalize_pinyin_key(py)
        is_cap = py[0].isupper()
        score = 0
        if not is_cap:
            score += 10
        if target_num and py_norm == target_num:
            score += 50
        elif py_base == target_base:
            score += 20
        scored.append((score, primary, alt))

    if not scored:
        # fallback including raw parts
        for py, raw_defs in candidates:
            parts = [p.strip() for p in raw_defs.split("/") if p.strip() and not p.startswith("CL:")]
            if parts:
                return parts[0], parts[1:3]
        return "", []

    scored.sort(key=lambda x: -x[0])
    return scored[0][1], scored[0][2]


def batch_translate_en_to_fr(texts: List[str], cache_file: Path) -> Dict[str, str]:
    cache: Dict[str, str] = {}
    if cache_file.exists():
        cache = json.loads(cache_file.read_text(encoding="utf-8"))
    missing = [t for t in dict.fromkeys(texts) if t and t not in cache]
    if missing:
        print(f"Translating {len(missing)} items to French via Bing/Alibaba (cached in {cache_file.name})...")

        # Group into chunks <= 800 chars joined by newline
        chunks: List[List[str]] = []
        curr: List[str] = []
        curr_len = 0
        for item in missing:
            clean = item.replace("\n", " ").strip()
            if curr and curr_len + len(clean) + 1 > 800:
                chunks.append(curr)
                curr = [clean]
                curr_len = len(clean)
            else:
                curr.append(clean)
                curr_len += len(clean) + 1
        if curr:
            chunks.append(curr)

        orig_by_clean = {t.replace("\n", " ").strip(): t for t in missing}

        for idx, chunk in enumerate(chunks):
            joined = "\n".join(chunk)
            translated_lines: Optional[List[str]] = None
            for engine in ("bing", "alibaba"):
                try:
                    res = ts.translate_text(joined, translator=engine, from_language="en", to_language="fr")
                    if res:
                        lines = [ln.replace("\xa0", " ").strip() for ln in str(res).split("\n")]
                        if len(lines) == len(chunk) and all(lines):
                            translated_lines = lines
                            break
                except Exception as exc:
                    print(f"{engine} chunk {idx} error: {exc}")

            if translated_lines:
                for clean, tgt in zip(chunk, translated_lines):
                    orig = orig_by_clean.get(clean, clean)
                    cache[orig] = tgt
            else:
                for clean in chunk:
                    orig = orig_by_clean.get(clean, clean)
                    for engine in ("bing", "alibaba"):
                        try:
                            time.sleep(0.1)
                            tgt = ts.translate_text(clean, translator=engine, from_language="en", to_language="fr")
                            if tgt and str(tgt).strip():
                                cache[orig] = str(tgt).replace("\xa0", " ").strip()
                                break
                        except Exception:
                            continue

            cache_file.write_text(json.dumps(cache, ensure_ascii=False, indent=2), encoding="utf-8")
            print(f"Translated chunk {idx + 1}/{len(chunks)}")

    return cache


def has_kw(text: str, keywords: List[str]) -> bool:
    for kw in keywords:
        k = kw.strip().lower()
        if not k:
            continue
        if re.search(r"(?<![a-zàâäéèêëîïôöùûüç])" + re.escape(k) + r"(?![a-zàâäéèêëîïôöùûüç])", text):
            return True
    return False


def classify_category(hanzi: str, pos: str, fr: str, en: str) -> str:
    text = f"{fr} {en}".lower()
    pos_s = pos or ""

    # Explicit high-confidence overrides for HSK 1-3 clarity
    greetings_words = {
        "你好", "您好", "谢谢", "不客气", "对不起", "没关系", "再见", "请", "请问",
        "我", "你", "您", "他", "她", "它", "我们", "你们", "他们", "她们",
        "名字", "叫", "姓", "先生", "女士", "小姐", "欢迎", "认识", "介绍", "高兴",
        "哪", "哪儿", "哪里", "谁", "什么", "怎么", "怎么样", "几", "多少", "吗", "呢", "吧",
    }
    if hanzi in greetings_words:
        return "greetings"

    grammar_words = {
        "的", "了", "着", "过", "得", "地", "和", "跟", "与", "或", "或者", "还是",
        "但是", "可是", "因为", "所以", "如果", "虽然", "而且", "不但", "不仅", "并且",
        "把", "被", "比", "对", "向", "往", "从", "离", "为", "为了", "关于", "除了",
        "个", "位", "本", "张", "件", "条", "辆", "只", "双", "套", "层", "种", "些",
        "很", "太", "非常", "真", "最", "更", "都", "也", "还", "就", "才", "又", "再",
        "已经", "正在", "一直", "一定", "可能", "大概", "必须", "应该", "能", "会", "可以",
        "不", "没", "没有", "别", "不要", "这", "这儿", "这里", "那", "那儿", "那里",
        "自己", "大家", "别人", "每", "各", "别的", "有的", "怎么", "为什么",
    }
    if hanzi in grammar_words or any(tag in pos_s for tag in ["助", "介", "连", "量", "代", "叹"]):
        if "量" in pos_s and has_kw(text, ["heure", "o'clock", "an", "année", "mois", "jour", "yuan", "dollar", "kilo", "mètre"]):
            pass
        else:
            return "grammar"

    if has_kw(text, [
        "papa", "maman", "mère", "père", "frère", "sœur", "fils", "fille", "mari", "épouse", "femme",
        "grand-père", "grand-mère", "oncle", "tante", "famille", "parent", "enfant", "garçon", "ami", "amie",
        "voisin", "camarade", "collègue", "copain", "copine", "bébé", "humain", "personne", "gens", "invité", "client",
        "father", "mother", "brother", "sister", "son", "daughter", "husband", "wife", "friend", "family", "uncle", "aunt", "neighbor", "grandpa", "grandma"
    ]):
        return "family"

    if has_kw(text, [
        "manger", "boire", "repas", "nourriture", "plat", "riz", "nouilles", "pain", "viande", "poisson",
        "poulet", "œuf", "lait", "eau", "thé", "café", "bière", "vin", "jus", "boisson", "fruit",
        "pomme", "banane", "pastèque", "raisin", "légume", "soupe", "sucre", "sel", "gâteau", "glace",
        "chocolat", "restaurant", "cuisine", "cuisiner", "petit-déjeuner", "déjeuner", "dîner",
        "tasse", "bol", "baguettes", "cuillère", "assiette", "bouteille", "délicieux", "faim", "soif",
        "sucré", "épicé", "salé", "goûter", "eat", "drink", "food", "rice", "noodle", "tea", "coffee", "fruit", "apple", "meal", "cook", "hungry", "thirsty", "taste"
    ]):
        return "food"

    if has_kw(text, [
        "acheter", "vendre", "payer", "prix", "argent", "monnaie", "yuan", "euro", "cher", "bon marché",
        "gratuit", "magasin", "supermarché", "marché", "boutique", "banque", "carte bancaire", "espèces",
        "facture", "commander", "choisir", "taille", "paire", "kilo", "gramme",
        "buy", "sell", "pay", "price", "money", "expensive", "cheap", "shop", "store", "supermarket", "bank"
    ]):
        return "shopping"

    if has_kw(text, [
        "école", "université", "classe", "étudiant", "élève", "professeur", "enseigner", "étudier",
        "apprendre", "lire", "écrire", "livre", "cahier", "stylo", "crayon", "dictionnaire", "examen",
        "note", "devoir", "question", "répondre", "réponse", "comprendre", "connaître", "savoir",
        "langue chinoise", "sinogramme", "caractère", "anglais", "langue", "mot", "phrase", "histoire", "mathématiques",
        "travail", "travailler", "entreprise", "bureau", "collègue", "patron", "réunion", "métier",
        "ordinateur", "téléphone", "internet", "e-mail", "logiciel", "livre numérique", "bibliothèque",
        "school", "university", "study", "learn", "teacher", "student", "book", "write", "read", "exam", "work", "job", "company", "office", "computer"
    ]):
        return "work_study"

    if has_kw(text, [
        "avion", "train", "tgv", "métro", "bus", "voiture", "vélo", "bateau", "taxi", "gare", "aéroport",
        "station", "arrêt", "billet", "passeport", "valise", "bagage", "carte", "voyage", "voyager",
        "hôtel", "rue", "route", "pont", "nord", "sud", "est", "ouest", "gauche", "droite", "devant",
        "derrière", "près", "loin", "chine", "pékin", "shanghai", "ville", "pays", "montagne", "mer",
        "rivière", "lac", "parc", "météo", "pluie", "neige", "vent", "soleil", "nuage",
        "feu tricolore", "conduire", "voler", "retourner", "arriver", "partir", "marcher", "distance",
        "train", "plane", "subway", "bus", "car", "bike", "ticket", "airport", "travel", "hotel", "road", "weather", "rain", "snow", "wind"
    ]):
        return "travel"

    if has_kw(text, [
        "zéro", "deux", "trois", "quatre", "cinq", "six", "sept", "huit", "neuf", "dix", "cent", "mille",
        "numéro", "heure", "minute", "seconde", "matin", "midi", "après-midi", "soir", "nuit",
        "aujourd'hui", "demain", "hier", "semaine", "mois", "année", "siècle", "saison",
        "printemps", "été", "automne", "hiver", "lundi", "mardi", "mercredi", "jeudi", "vendredi",
        "samedi", "dimanche", "tôt", "tard", "toujours", "souvent", "parfois", "jamais", "bientôt",
        "passé", "futur", "anniversaire", "calendrier", "horloge", "montre", "fois",
        "number", "hour", "minute", "year", "month", "week", "day", "today", "tomorrow", "yesterday", "season", "spring", "summer", "autumn", "winter"
    ]) or "数" in pos_s or "时" in pos_s:
        return "time_numbers"

    if has_kw(text, [
        "corps", "tête", "cheveux", "visage", "œil", "yeux", "oreille", "nez", "bouche", "dent",
        "main", "pied", "jambe", "bras", "dos", "ventre", "cœur", "malade", "maladie", "fièvre",
        "rhume", "douleur", "médecin", "hôpital", "médicament", "repos", "dormir", "sommeil",
        "santé", "sport", "courir", "nager", "football", "basket", "ballon", "gym", "heureux",
        "content", "triste", "en colère", "inquiet", "peur", "nerveux", "fatigué", "ennuyeux", "aimer", "amour",
        "body", "head", "eye", "ear", "nose", "mouth", "hand", "foot", "sick", "fever", "hospital", "doctor", "medicine", "sport", "happy", "sad", "angry", "tired"
    ]):
        return "body_health"

    if has_kw(text, [
        "maison", "appartement", "chambre", "salon", "cuisine", "salle de bain", "toilettes", "porte",
        "fenêtre", "mur", "sol", "table", "chaise", "lit", "armoire", "canapé", "lampe", "télévision",
        "réfrigérateur", "climatisation", "clé", "vêtement", "habit", "chemise", "pantalon", "robe",
        "jupe", "chaussure", "chapeau", "lunettes", "écouteurs", "sac", "parapluie", "nettoyer", "balayer",
        "laver", "chat", "chien", "oiseau", "panda", "fleur", "arbre", "herbe", "musique", "film", "photo",
        "house", "room", "door", "window", "table", "chair", "bed", "clothes", "shirt", "shoes", "clean", "cat", "dog", "flower", "music", "movie"
    ]):
        return "home"

    if "形" in pos_s or has_kw(text, [
        "grand", "petit", "long", "court", "haut", "bas", "gros", "mince", "nouveau", "vieux", "jeune",
        "bon", "mauvais", "beau", "joli", "mignon", "intelligent", "facile", "difficile", "rapide", "lent",
        "chaud", "froid", "rouge", "bleu", "vert", "jaune", "blanc", "noir", "clair", "sombre", "propre",
        "sale", "important", "intéressant", "simple", "pareil", "différent", "frais", "lourd", "léger",
        "big", "small", "tall", "short", "new", "old", "good", "bad", "beautiful", "fast", "slow", "hot", "cold", "color", "red", "blue", "green", "white", "black"
    ]):
        return "descriptions"

    if "动" in pos_s:
        return "actions"

    return "home"


# Curated OpenMoji hexcode mapping for concrete HSK 1-3 words (verified against openmoji.json)
CURATED_OPENMOJI_KEYWORDS: Dict[str, List[str]] = {
    "爱": ["red heart", "2764"],
    "爸爸": ["man", "1F468"],
    "妈妈": ["woman", "1F469"],
    "哥哥": ["boy", "1F466"],
    "弟弟": ["boy", "1F466"],
    "姐姐": ["girl", "1F467"],
    "妹妹": ["girl", "1F467"],
    "爷爷": ["old man", "1F474"],
    "奶奶": ["old woman", "1F475"],
    "家庭": ["family", "1F46A"],
    "家": ["house", "1F3E0"],
    "朋友": ["people holding hands", "1F9D1-200D-1F91D-200D-1F9D1"],
    "老师": ["woman teacher", "1F469-200D-1F3EB"],
    "学生": ["student", "1F9D1-200D-1F393"],
    "医生": ["health worker", "1F9D1-200D-2695-FE0F"],
    "医院": ["hospital", "1F3E5"],
    "学校": ["school", "1F3EB"],
    "机场": ["airplane departure", "1F6EB"],
    "飞机": ["airplane", "2708"],
    "火车": ["locomotive", "1F682"],
    "高铁": ["high-speed train", "1F684"],
    "火车站": ["station", "1F689"],
    "地铁": ["metro", "1F687"],
    "公共汽车": ["bus", "1F68C"],
    "出租车": ["taxi", "1F695"],
    "汽车": ["automobile", "1F697"],
    "车": ["automobile", "1F697"],
    "自行车": ["bicycle", "1F6B2"],
    "船": ["ship", "1F6A2"],
    "宾馆": ["hotel", "1F3E8"],
    "饭店": ["fork and knife with plate", "1F37D"],
    "超市": ["shopping cart", "1F6D2"],
    "商店": ["convenience store", "1F3EA"],
    "银行": ["bank", "1F3E6"],
    "公园": ["national park", "1F3DE"],
    "图书馆": ["books", "1F4DA"],
    "电影院": ["cinema", "1F3A6"],
    "电影": ["clapper board", "1F3AC"],
    "音乐": ["musical notes", "1F3B6"],
    "唱歌": ["microphone", "1F3A4"],
    "跳舞": ["woman dancing", "1F483"],
    "照相": ["camera", "1F4F7"],
    "照片": ["framed picture", "1F5BC"],
    "书": ["open book", "1F4D6"],
    "电子书": ["e-book", "1F4F1"],
    "词典": ["closed book", "1F4D5"],
    "报纸": ["newspaper", "1F4F0"],
    "笔": ["pen", "1F58A"],
    "铅笔": ["pencil", "270F"],
    "电脑": ["laptop", "1F4BB"],
    "手机": ["mobile phone", "1F4F1"],
    "电话": ["telephone", "260E"],
    "电视": ["television", "1F4FA"],
    "冰箱": ["refrigerator", "1F9CA"],
    "桌子": ["table", "1FA91"],
    "椅子": ["chair", "1FA91"],
    "床": ["bed", "1F6CF"],
    "门": ["door", "1F6AA"],
    "窗户": ["window", "1FA9F"],
    "钥匙": ["key", "1F511"],
    "包": ["handbag", "1F45C"],
    "箱子": ["luggage", "1F9F3"],
    "伞": ["umbrella", "2602"],
    "眼镜": ["glasses", "1F453"],
    "手表": ["watch", "231A"],
    "钟": ["alarm clock", "23F0"],
    "衣服": ["t-shirt", "1F455"],
    "衬衫": ["necktie", "1F454"],
    "裤子": ["jeans", "1F456"],
    "裙子": ["dress", "1F457"],
    "鞋": ["running shoe", "1F45F"],
    "帽子": ["billed cap", "1F9E2"],
    "钱": ["money bag", "1F4B0"],
    "苹果": ["red apple", "1F34E"],
    "香蕉": ["banana", "1F34C"],
    "西瓜": ["watermelon", "1F349"],
    "葡萄": ["grapes", "1F347"],
    "水果": ["tangerine", "1F34A"],
    "菜": ["leafy green", "1F96C"],
    "米饭": ["cooked rice", "1F35A"],
    "面条": ["steaming bowl", "1F35C"],
    "面条儿": ["steaming bowl", "1F35C"],
    "面包": ["bread", "1F35E"],
    "鸡蛋": ["egg", "1F95A"],
    "肉": ["cut of meat", "1F969"],
    "鱼": ["fish", "1F41F"],
    "鸡": ["chicken", "1F414"],
    "牛奶": ["glass of milk", "1F95B"],
    "水": ["droplet", "1F4A7"],
    "矿泉水": ["cup with straw", "1F964"],
    "茶": ["teacup without handle", "1F375"],
    "咖啡": ["hot beverage", "2615"],
    "啤酒": ["beer mug", "1F37A"],
    "果汁": ["beverage box", "1F9C3"],
    "饮料": ["tropical drink", "1F379"],
    "蛋糕": ["birthday cake", "1F382"],
    "巧克力": ["chocolate bar", "1F36B"],
    "冰激凌": ["soft ice cream", "1F366"],
    "冰": ["ice", "1F9CA"],
    "糖": ["candy", "1F36C"],
    "筷子": ["chopsticks", "1F962"],
    "勺子": ["spoon", "1F944"],
    "碗": ["bowl with spoon", "1F963"],
    "杯子": ["cup with straw", "1F964"],
    "盘子": ["fork and knife with plate", "1F37D"],
    "猫": ["cat face", "1F431"],
    "小猫": ["cat", "1F408"],
    "狗": ["dog face", "1F436"],
    "鸟": ["bird", "1F426"],
    "大熊猫": ["panda", "1F43C"],
    "马": ["horse", "1F40E"],
    "牛": ["cow", "1F404"],
    "羊": ["ewe", "1F411"],
    "蝴蝶": ["butterfly", "1F98B"],
    "花": ["blossom", "1F33C"],
    "树": ["deciduous tree", "1F333"],
    "草": ["seedling", "1F331"],
    "山": ["mountain", "26F0"],
    "河": ["water wave", "1F30A"],
    "海": ["water wave", "1F30A"],
    "太阳": ["sun", "2600"],
    "月亮": ["crescent moon", "1F319"],
    "星星": ["star", "2B50"],
    "云": ["cloud", "2601"],
    "雨": ["cloud with rain", "1F327"],
    "下雨": ["cloud with rain", "1F327"],
    "雪": ["snowflake", "2744"],
    "风": ["wind face", "1F32C"],
    "火": ["fire", "1F525"],
    "红绿灯": ["horizontal traffic light", "1F6A5"],
    "地图": ["world map", "1F5FA"],
    "护照": ["passport control", "1F6C2"],
    "票": ["ticket", "1F3AB"],
    "足球": ["soccer ball", "26BD"],
    "篮球": ["basketball", "1F3C0"],
    "游泳": ["person swimming", "1F3CA"],
    "跑步": ["person running", "1F3C3"],
    "爬山": ["person climbing", "1F9D7"],
    "睡觉": ["sleeping face", "1F634"],
    "哭": ["crying face", "1F622"],
    "笑": ["grinning face with smiling eyes", "1F604"],
    "高兴": ["grinning face", "1F600"],
    "快乐": ["partying face", "1F973"],
    "生气": ["angry face", "1F620"],
    "害怕": ["fearful face", "1F628"],
    "累": ["weary face", "1F629"],
    "饿": ["drooling face", "1F924"],
    "热": ["hot face", "1F975"],
    "冷": ["cold face", "1F976"],
    "生病": ["face with thermometer", "1F912"],
    "发烧": ["face with thermometer", "1F912"],
    "药": ["pill", "1F48A"],
    "耳": ["ear", "1F442"],
    "耳朵": ["ear", "1F442"],
    "耳机": ["headphone", "1F3A7"],
    "眼睛": ["eyes", "1F440"],
    "鼻子": ["nose", "1F443"],
    "嘴": ["mouth", "1F444"],
    "手": ["raised hand", "270B"],
    "脚": ["foot", "1F9B6"],
    "头": ["bust in silhouette", "1F464"],
    "头发": ["woman: medium hair", "1F469"],
    "牙齿": ["tooth", "1F9B7"],
    "生日": ["wrapped gift", "1F381"],
    "礼物": ["wrapped gift", "1F381"],
    "中国": ["flag: China", "1F1E8-1F1F3"],
    "红": ["red circle", "1F534"],
    "蓝": ["blue circle", "1F535"],
    "绿": ["green circle", "1F7E2"],
    "黄": ["yellow circle", "1F7E1"],
    "白": ["white circle", "26AA"],
    "黑": ["black circle", "26AB"],
    "一": ["keycap: 1", "0031-FE0F-20E3"],
    "二": ["keycap: 2", "0032-FE0F-20E3"],
    "三": ["keycap: 3", "0033-FE0F-20E3"],
    "四": ["keycap: 4", "0034-FE0F-20E3"],
    "五": ["keycap: 5", "0035-FE0F-20E3"],
    "六": ["keycap: 6", "0036-FE0F-20E3"],
    "七": ["keycap: 7", "0037-FE0F-20E3"],
    "八": ["keycap: 8", "0038-FE0F-20E3"],
    "九": ["keycap: 9", "0039-FE0F-20E3"],
    "十": ["keycap: 10", "1F51F"],
    "百": ["hundred points", "1F4AF"],
}


def build_openmoji_index() -> Tuple[Dict[str, dict], Dict[str, dict]]:
    data = json.loads(OPENMOJI_JSON.read_text(encoding="utf-8"))
    by_hex: Dict[str, dict] = {}
    by_kw: Dict[str, dict] = {}
    for entry in data:
        if entry.get("skintone"):
            continue
        hx = entry["hexcode"]
        svg_path = OPENMOJI_SVG_DIR / f"{hx}.svg"
        if not svg_path.exists():
            continue
        by_hex[hx] = entry
        if entry.get("group") in ("flags", "extras-openmoji", "component"):
            continue
        ann = entry.get("annotation", "").lower().strip()
        if ann and ann not in by_kw:
            by_kw[ann] = entry
        for tag in (entry.get("tags") or "").split(","):
            t = tag.strip().lower()
            if t and len(t) >= 3 and t not in by_kw:
                by_kw[t] = entry
    return by_hex, by_kw


def pick_illustration(hanzi: str, en_list: List[str], by_hex: Dict[str, dict], by_kw: Dict[str, dict]) -> Optional[str]:
    if hanzi in CURATED_OPENMOJI_KEYWORDS:
        _label, hx = CURATED_OPENMOJI_KEYWORDS[hanzi]
        if hx in by_hex:
            return hx
    # Try exact English token match on clean short concrete glosses
    for gloss in en_list:
        for seg in re.split(r"[;,/]", gloss):
            s = re.sub(r"\([^)]*\)", "", seg).strip().lower()
            s = re.sub(r"^(a|an|the|to)\s+", "", s).strip()
            if not s or " " in s and len(s.split()) > 2:
                continue
            if s in by_kw:
                entry = by_kw[s]
                # Avoid misleading smileys/symbols for grammatical words
                if entry.get("group") == "symbols" and s not in {"question", "number", "hundred", "plus", "minus"}:
                    continue
                return entry["hexcode"]
    return None


def main() -> None:
    ILLUS_DIR.mkdir(parents=True, exist_ok=True)
    SRC_DATA.mkdir(parents=True, exist_ok=True)

    overrides = json.loads((ROOT / "scripts" / "fr_overrides.json").read_text(encoding="utf-8"))
    by_id_fr: Dict[str, str] = overrides.get("byId", {})
    by_hanzi_fr: Dict[str, str] = overrides.get("byHanzi", {})
    char_fr_overrides: Dict[str, str] = overrides.get("charOverrides", {})

    hsk_all = json.loads((CACHE / "hsk-3.0-all.json").read_text(encoding="utf-8"))
    raw_words = [x for x in hsk_all if str(x.get("level")) in ("1", "2", "3")]
    assert len(raw_words) == 1000, f"Expected 1000 HSK 1-3 words, got {len(raw_words)}"

    # Load marpalo HSK 3.0 data for English glosses & pinyin_num
    marpalo_by_id: Dict[int, dict] = {}
    marpalo_by_word: Dict[str, List[dict]] = defaultdict(list)
    for lvl in (1, 2, 3):
        mdata = json.loads((CACHE / f"hsk30-words-{lvl}.json").read_text(encoding="utf-8"))
        for item in mdata["items"]:
            marpalo_by_id[item["id"]] = item
            marpalo_by_word[item["word"]].append(item)

    cf = load_cfdict()
    by_hex, by_kw = build_openmoji_index()

    # First pass: resolve English glosses and CFDICT French
    en_to_translate: List[str] = []
    prelim_words = []

    for w in raw_words:
        wid = int(w["id"])
        level = int(w["level"])
        hanzi = w["hanzi"]
        pinyin = w["pinyin"]
        pos = w.get("part_of_speech") or ""

        m_item = marpalo_by_id.get(wid)
        if not m_item or m_item.get("word") != hanzi:
            # Match by hanzi + pinyin
            cands = marpalo_by_word.get(hanzi, [])
            m_item = cands[0] if cands else None
            for c in cands:
                defs = c.get("full_definitions") or c.get("official_definitions") or []
                if defs and normalize_pinyin_key(defs[0].get("pinyin", "")) == normalize_pinyin_key(pinyin):
                    m_item = c
                    break

        pinyin_num = ""
        en_meanings: List[str] = []
        if m_item:
            for d in (m_item.get("full_definitions") or []):
                if not pinyin_num and d.get("pinyin_num"):
                    pinyin_num = d["pinyin_num"]
                en_meanings.extend(d.get("meanings") or [])
            if not en_meanings:
                for d in (m_item.get("official_definitions") or []):
                    if not pinyin_num and d.get("pinyin_num"):
                        pinyin_num = d["pinyin_num"]
                    en_meanings.extend(d.get("meanings") or [])

        fr_main = ""
        fr_alt: List[str] = []
        if str(wid) in by_id_fr:
            fr_main = by_id_fr[str(wid)]
        elif hanzi in by_hanzi_fr:
            fr_main = by_hanzi_fr[hanzi]
        else:
            fr_main, fr_alt = lookup_cfdict(cf, hanzi, pinyin, pinyin_num)

        en_clean = "; ".join(en_meanings[:2]) if en_meanings else ""
        if not fr_main and en_clean:
            en_to_translate.append(en_clean)

        prelim_words.append({
            "id": wid,
            "level": level,
            "hanzi": hanzi,
            "pinyin": pinyin,
            "pinyinNum": pinyin_num,
            "pos": pos,
            "fr": fr_main,
            "frAlt": fr_alt,
            "en": en_clean,
            "enList": en_meanings,
        })

    # Collect unique characters across all 1,000 words
    word_by_single_hanzi: Dict[str, dict] = {}
    for pw in prelim_words:
        if len(pw["hanzi"]) == 1 and pw["hanzi"] not in word_by_single_hanzi:
            word_by_single_hanzi[pw["hanzi"]] = pw

    unique_chars_map: Dict[str, dict] = {}
    for pw in prelim_words:
        for ch in pw["hanzi"]:
            if "\u4e00" <= ch <= "\u9fff":
                if ch not in unique_chars_map:
                    unique_chars_map[ch] = {
                        "char": ch,
                        "level": pw["level"],
                        "wordIds": [],
                    }
                unique_chars_map[ch]["level"] = min(unique_chars_map[ch]["level"], pw["level"])
                unique_chars_map[ch]["wordIds"].append(pw["id"])

    # Resolve French for unique characters
    for ch, cinfo in unique_chars_map.items():
        if ch in char_fr_overrides:
            cinfo["fr"] = char_fr_overrides[ch]
            cinfo["pinyin"] = word_by_single_hanzi[ch]["pinyin"] if ch in word_by_single_hanzi else (cf.get(ch, [("", "")])[0][0])
        elif ch in word_by_single_hanzi and word_by_single_hanzi[ch]["fr"]:
            cinfo["fr"] = word_by_single_hanzi[ch]["fr"]
            cinfo["pinyin"] = word_by_single_hanzi[ch]["pinyin"]
        else:
            py_hint = cf[ch][0][0] if ch in cf else ""
            fr_c, _ = lookup_cfdict(cf, ch, py_hint, py_hint)
            cinfo["fr"] = fr_c
            cinfo["pinyin"] = py_hint

    # Load OpenCC-free sentence corpus from hsk-sentences-audio
    all_sentences = json.loads(SENTENCES_JSON.read_text(encoding="utf-8"))
    lvl13_sents = [
        s for s in all_sentences
        if ((s.get("exam_vocab_level_2025") or 99) <= 3 or s.get("hsk_level", 99) <= 3)
        and 3 <= len(s.get("chinese", "")) <= 24
    ]
    # Prefer shorter, clean sentences
    lvl13_sents.sort(key=lambda s: (int(s.get("exam_vocab_level_2025") or s.get("hsk_level") or 3), len(s.get("chinese", ""))))

    # Map hanzi -> best matching sentences
    hanzi_to_sents: Dict[str, List[dict]] = defaultdict(list)
    word_hanzi_set = {pw["hanzi"] for pw in prelim_words}
    for s in lvl13_sents:
        toks = {t["word"] for t in s.get("tokens", [])}
        matched = toks & word_hanzi_set
        for wh in word_hanzi_set:
            if len(wh) >= 2 and wh in s["chinese"]:
                matched.add(wh)
            elif len(wh) == 1 and wh in toks:
                matched.add(wh)
        for m_h in matched:
            hanzi_to_sents[m_h].append(s)

    # Greedy sentence selection: pick 1 best sentence per word (reusing already picked sentences when great!)
    selected_sents_by_sid: Dict[str, dict] = {}
    word_sentence_id: Dict[int, str] = {}

    for pw in prelim_words:
        hz = pw["hanzi"]
        cands = hanzi_to_sents.get(hz, [])
        chosen = None
        # First check if an already-selected sentence covers this word
        for c in cands:
            if c["id"] in selected_sents_by_sid:
                chosen = c
                break
        if not chosen and cands:
            # Prefer a sentence matching level and short length
            cands_sorted = sorted(
                cands,
                key=lambda s: (
                    abs((s.get("exam_vocab_level_2025") or s.get("hsk_level") or 2) - pw["level"]),
                    len(s.get("chinese", "")),
                ),
            )
            chosen = cands_sorted[0]
            selected_sents_by_sid[chosen["id"]] = chosen
        if chosen:
            word_sentence_id[pw["id"]] = chosen["id"]

    # Add handcrafted sentences for any uncovered word
    handcrafted = json.loads((ROOT / "scripts" / "handcrafted_sentences.json").read_text(encoding="utf-8"))
    hc_by_hanzi = {h["targetHanzi"]: h for h in handcrafted}
    for pw in prelim_words:
        if pw["id"] not in word_sentence_id:
            hz = pw["hanzi"]
            if hz in hc_by_hanzi:
                hc = hc_by_hanzi[hz]
                sid = f"hc-{pw['id']}"
                selected_sents_by_sid[sid] = {
                    "id": sid,
                    "hsk_level": hc["level"],
                    "chinese": hc["chinese"],
                    "pinyin": hc["pinyin"],
                    "translation": {"en": "", "fr": hc["fr"]},
                    "tokens": hc["tokens"],
                    "handcrafted": True,
                }
                word_sentence_id[pw["id"]] = sid

    # Translate English sentences and any missing word glosses to French
    sent_en_texts = [
        s["translation"]["en"]
        for s in selected_sents_by_sid.values()
        if not s.get("handcrafted") and s.get("translation", {}).get("en")
    ]
    word_en_cache = batch_translate_en_to_fr(en_to_translate, CACHE / "fr_words_cache.json")
    sent_en_cache = batch_translate_en_to_fr(sent_en_texts, CACHE / "fr_sentences_cache.json")

    # Also build fast hanzi->fr map for token glosses
    hanzi_to_fr_lookup: Dict[str, str] = {}
    for pw in prelim_words:
        if not pw["fr"] and pw["en"]:
            pw["fr"] = word_en_cache.get(pw["en"], pw["en"])
        if pw["fr"] and pw["hanzi"] not in hanzi_to_fr_lookup:
            hanzi_to_fr_lookup[pw["hanzi"]] = pw["fr"]

    # Ensure every unique char has French and audio ref
    chars_out = []
    for idx, ch in enumerate(sorted(unique_chars_map.keys(), key=lambda c: (unique_chars_map[c]["level"], ord(c)))):
        cinfo = unique_chars_map[ch]
        if not cinfo.get("fr"):
            cinfo["fr"] = hanzi_to_fr_lookup.get(ch, "caractère chinois")
        # Normalize numbered pinyin to readable if needed
        py_display = cinfo.get("pinyin") or ""
        hex_code = f"{ord(ch):04X}"
        single_w = word_by_single_hanzi.get(ch)
        audio_path = f"audio/words/w_{single_w['id']}.mp3" if single_w else f"audio/chars/c_{hex_code}.mp3"
        chars_out.append({
            "char": ch,
            "hex": hex_code,
            "level": cinfo["level"],
            "pinyin": py_display,
            "fr": cinfo["fr"],
            "audio": audio_path,
            "wordIds": cinfo["wordIds"],
        })

    # Finalize words, categories, and units
    grouped_units: Dict[Tuple[int, str], List[dict]] = defaultdict(list)

    for pw in prelim_words:
        cat_id = classify_category(pw["hanzi"], pw["pos"], pw["fr"], pw["en"])
        pw["categoryId"] = cat_id
        pw["audio"] = f"audio/words/w_{pw['id']}.mp3"
        pw["sentenceId"] = word_sentence_id.get(pw["id"])
        grouped_units[(pw["level"], cat_id)].append(pw)

    # Build units (paliers of ~12-18 words per level & category)
    units_out = []
    cat_order = [c["id"] for c in CATEGORIES]
    cat_meta = {c["id"]: c for c in CATEGORIES}
    unit_counter = 1

    for level in (1, 2, 3):
        for cat_id in cat_order:
            items = grouped_units.get((level, cat_id), [])
            if not items:
                continue
            # Split cleanly into chunks of max 16 words
            n = len(items)
            if n <= 18:
                chunks = [items]
            else:
                num_chunks = (n + 14) // 15
                chunk_size = (n + num_chunks - 1) // num_chunks
                chunks = [items[i : i + chunk_size] for i in range(0, n, chunk_size)]
            for idx_c, ch_items in enumerate(chunks, start=1):
                uid = f"hsk{level}-{cat_id}-{idx_c}"
                title = cat_meta[cat_id]["label"] if len(chunks) == 1 else f"{cat_meta[cat_id]['short']} — Palier {idx_c}"
                units_out.append({
                    "id": uid,
                    "order": unit_counter,
                    "level": level,
                    "categoryId": cat_id,
                    "title": title,
                    "wordIds": [x["id"] for x in ch_items],
                })
                for x in ch_items:
                    x["unitId"] = uid
                unit_counter += 1

    # Format final words list
    words_out = [
        {
            "id": pw["id"],
            "level": pw["level"],
            "hanzi": pw["hanzi"],
            "pinyin": pw["pinyin"],
            "pos": pw["pos"],
            "fr": pw["fr"],
            "frAlt": pw["frAlt"],
            "categoryId": pw["categoryId"],
            "unitId": pw["unitId"],
            "audio": pw["audio"],
            "sentenceId": pw["sentenceId"],
            "chars": [c for c in pw["hanzi"] if "\u4e00" <= c <= "\u9fff"],
        }
        for pw in prelim_words
    ]

    # Format final sentences list
    sentences_out = []
    for sid, s in selected_sents_by_sid.items():
        if s.get("handcrafted"):
            fr_sent = s["translation"]["fr"]
            tokens = s["tokens"]
        else:
            en_sent = s["translation"]["en"]
            fr_sent = sent_en_cache.get(en_sent, en_sent)
            tokens = []
            for t in s.get("tokens", []):
                tw = t["word"]
                t_fr = hanzi_to_fr_lookup.get(tw) or ""
                if not t_fr:
                    # quick lookup in cfdict
                    t_fr, _ = lookup_cfdict(cf, tw, t.get("pinyin", ""))
                tokens.append({
                    "word": tw,
                    "pinyin": t.get("pinyin", ""),
                    "fr": t_fr,
                })
        sentences_out.append({
            "id": sid,
            "level": int(s.get("exam_vocab_level_2025") or s.get("hsk_level") or 2),
            "hanzi": s["chinese"],
            "pinyin": s["pinyin"],
            "fr": fr_sent,
            "audio": f"audio/sentences/s_{sid}.mp3",
            "tokens": tokens,
        })

    (SRC_DATA / "hskWords.json").write_text(json.dumps(words_out, ensure_ascii=False, indent=2), encoding="utf-8")
    (SRC_DATA / "hskChars.json").write_text(json.dumps(chars_out, ensure_ascii=False, indent=2), encoding="utf-8")
    (SRC_DATA / "hskSentences.json").write_text(json.dumps(sentences_out, ensure_ascii=False, indent=2), encoding="utf-8")
    (SRC_DATA / "hskUnits.json").write_text(json.dumps(units_out, ensure_ascii=False, indent=2), encoding="utf-8")

    cats_ts = "export interface HskCategory {\n  id: string;\n  label: string;\n  short: string;\n  desc: string;\n}\n\nexport const HSK_CATEGORIES: HskCategory[] = " + json.dumps(CATEGORIES, ensure_ascii=False, indent=2) + ";\n"
    (SRC_DATA / "hskCategories.ts").write_text(cats_ts, encoding="utf-8")

    # Summary stats
    with_sent = sum(1 for w in words_out if w["sentenceId"])
    empty_fr = sum(1 for w in words_out if not w["fr"].strip())
    empty_char_fr = sum(1 for c in chars_out if not c["fr"].strip())
    print(f"Words: {len(words_out)} (L1={sum(1 for w in words_out if w['level']==1)}, L2={sum(1 for w in words_out if w['level']==2)}, L3={sum(1 for w in words_out if w['level']==3)})")
    print(f"Unique Chars: {len(chars_out)} (empty fr={empty_char_fr})")
    print(f"Units (paliers): {len(units_out)}")
    print(f"Sentences: {len(sentences_out)} (words with sentence={with_sent}/1000)")
    print(f"Empty FR words: {empty_fr}")


if __name__ == "__main__":
    main()
