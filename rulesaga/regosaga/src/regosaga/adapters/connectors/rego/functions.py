"""Functions that rulesaga provides to rules, called as `system.<name>` after `import data.system`.

Only the library declares functions: applications cannot register their own. Each one is pure: it reads its
arguments and nothing else, changes nothing and needs only the standard library. Only `regorus` runs them.

Benchmark: one call should take less than 2 ms. The rules process loads this file by its path, so it imports
nothing of `regosaga`.
"""

import unicodedata

NAMESPACE = "system"
DEFAULT_MIN_SIMILARITY = 0.95
_FIRST_ACCENT, _LAST_ACCENT = "\u0300", "\u036f"  # "combining diacritical marks": Latin, Greek, Cyrillic


def jaro_winkler(s1: str, s2: str, p: float = 0.1, max_prefix: int = 4) -> float:  # noqa: C901 - the algorithm as one piece
    """The Jaro-Winkler similarity of two strings, from 0.0 to 1.0, ignoring case and surrounding spaces.

    Jaro counts the characters both strings share within a window, and how many of them are out of order.
    Winkler raises the score of strings that start alike, by `p` for each of up to `max_prefix` characters.
    The time grows with the product of the two lengths.
    """
    s1 = s1.strip().lower()
    s2 = s2.strip().lower()

    if s1 == s2:
        return 1.0

    len1, len2 = len(s1), len(s2)
    if len1 == 0 or len2 == 0:
        return 0.0

    # 1. the matching window
    match_distance = max((max(len1, len2) // 2) - 1, 0)
    s1_matches = [False] * len1
    s2_matches = [False] * len2
    matches = 0

    # 2. matching characters within the window
    for i in range(len1):
        start = max(0, i - match_distance)
        end = min(i + match_distance + 1, len2)
        for j in range(start, end):
            if s2_matches[j] or s1[i] != s2[j]:
                continue
            s1_matches[i] = True
            s2_matches[j] = True
            matches += 1
            break

    if matches == 0:
        return 0.0

    # 3. transpositions: matched characters in a different order
    transpositions = 0
    k = 0
    for i in range(len1):
        if not s1_matches[i]:
            continue
        while not s2_matches[k]:
            k += 1
        if s1[i] != s2[k]:
            transpositions += 1
        k += 1

    # 4. the Jaro similarity
    jaro_score = ((matches / len1) + (matches / len2) + ((matches - (transpositions / 2)) / matches)) / 3.0

    # 5. the Winkler boost for a shared beginning
    prefix = 0
    for i in range(min(len1, len2, max_prefix)):
        if s1[i] != s2[i]:
            break
        prefix += 1
    p = min(p, 1.0 / max_prefix)  # keeps the score at 1.0 or less

    return jaro_score + (prefix * p * (1.0 - jaro_score))


def normalize_name(name: str) -> str:
    """A name without case, surrounding spaces and accents, so `José` equals `jose`.

    Only the accents of Latin, Greek and Cyrillic letters are dropped. Marks of other scripts stay, as they tell
    names apart: `パパ` is not `ハハ`. Letters that are not a letter with an accent, such as `ø` or `ß`, stay.
    """
    split = unicodedata.normalize("NFKD", name.lower())
    plain = "".join(char for char in split if not _FIRST_ACCENT <= char <= _LAST_ACCENT)
    return unicodedata.normalize("NFC", plain).strip()


def name_similarity_at(name1: object, name2: object, min_similarity: object) -> bool:
    """Whether two names reach `min_similarity` by `jaro_winkler`, after `normalize_name`.

    Rego: `system.name_similarity_at(a, b, 0.90)`.

    True means similar, not the same person: `Daniel` and `Daniela` score 0.97. Words are compared in the order
    given, so `Smith John` is not similar to `John Smith`.

    Two blank names are similar; one blank name is not similar to a name. False, never an error, when a name is
    not a string or `min_similarity` is not a number from 0 to 1. In Rego a call on a missing fact is undefined,
    so `not system.name_similarity_at(...)` is then true.

    There is no length limit. Measured on one Linux machine: 0.1 ms for names of 50 characters and 1.5 ms for
    300; the 2 ms benchmark is passed between 350 and 400.
    """
    if not isinstance(name1, str) or not isinstance(name2, str):
        return False
    if isinstance(min_similarity, bool) or not isinstance(min_similarity, int | float):
        return False
    if not 0 <= min_similarity <= 1:
        return False
    return jaro_winkler(normalize_name(name1), normalize_name(name2)) >= min_similarity


def name_similarity(name1: object, name2: object) -> bool:
    """`name_similarity_at` with a minimum of 0.95. Rego: `system.name_similarity(a, b)`."""
    return name_similarity_at(name1, name2, DEFAULT_MIN_SIMILARITY)


# name in rules, number of arguments, implementation
FUNCTIONS = (
    ("name_similarity", 2, name_similarity),
    ("name_similarity_at", 3, name_similarity_at),
)


def stand_in() -> str:
    """A Rego module with the names and argument counts of `FUNCTIONS`, for `opa check`, which runs no Python."""
    declared = "".join(
        f"\n{name}({', '.join(f'_a{number}' for number in range(arity))}) := true\n" for name, arity, _ in FUNCTIONS
    )
    return f"package {NAMESPACE}\n\nimport rego.v1\n{declared}"
