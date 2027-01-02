import pytest

from regosaga.adapters.connectors.rego import functions
from regosaga.adapters.connectors.rego.functions import name_similarity, name_similarity_at

SIMILAR = [
    ("John Smith", "John Smith"),
    ("John Smith", "  JOHN SMITH "),
    ("José Pereira", "Jose Pereira"),
    ("Zoë Müller", "Zoe Muller"),
    ("João Araújo", "joao araujo"),
    ("Jonathan Smith", "Jonathon Smith"),
    ("Martha Jones", "Marhta Jones"),
    ("Michael Johnson", "Micheal Johnson"),
    ("Christopher Lee", "Christoper Lee"),
    ("Fernanda Oliveira", "Fernanda Olivera"),
    ("Mohammed Ali", "Mohamed Ali"),
    ("Elizabeth Brown", "Elisabeth Brown"),
    ("Sarah Connor", "Sara Conor"),
    # different people: similar names are not proof of identity
    ("Daniel", "Daniela"),
    ("John Smith Jr", "John Smith Sr"),
]
NOT_SIMILAR = [
    ("Paulo Souza", "Paula Souza"),
    ("Mario Rossi", "Maria Rossi"),
    ("Peter Parker", "Peter Porter"),
    ("Julia Martins", "Juliana Martins"),
    ("John Smith", "Jon Smyth"),
    ("Katherine Miller", "Katharine Miller"),
    ("Maria Silva", "Maria da Silva"),
    ("Søren Berg", "Soren Berg"),
    ("John Smith", "John Smits Ltd"),
    ("Carlos Santos", "Carla Santos"),
    ("John Smith", "Jane Smith"),
    ("J. Smith", "John Smith"),
    ("Bob Taylor", "Robert Taylor"),
    ("Smith John", "John Smith"),
    ("John Smith", "Mary Johnson"),
]


@pytest.mark.parametrize(("one", "other"), SIMILAR)
def test_similar_names(one, other):
    assert name_similarity(one, other)
    assert name_similarity(other, one)


@pytest.mark.parametrize(("one", "other"), NOT_SIMILAR)
def test_names_that_are_not_similar(one, other):
    assert not name_similarity(one, other)
    assert not name_similarity(other, one)


@pytest.mark.parametrize(
    ("one", "other", "score"),
    [("MARTHA", "MARHTA", 0.9611), ("DWAYNE", "DUANE", 0.84), ("DIXON", "DICKSONX", 0.8133), ("ab", "xy", 0.0)],
)
def test_jaro_winkler_gives_the_published_scores(one, other, score):
    assert functions.jaro_winkler(one, other) == pytest.approx(score, abs=1e-4)


def test_jaro_winkler_never_exceeds_one_with_a_large_boost():
    assert functions.jaro_winkler("abcdx", "abcdy", p=5) <= 1.0


@pytest.mark.parametrize(
    ("one", "other"),
    [("がくと", "かくと"), ("パパ", "ハハ"), ("น้อย", "นอย"), ("क्रम", "करम")],
)
def test_marks_of_other_scripts_tell_names_apart(one, other):
    assert functions.normalize_name(one) != functions.normalize_name(other)
    assert not name_similarity_at(one, other, 1)


def test_two_blank_names_are_similar_and_one_is_not():
    assert name_similarity("", "   ")
    assert not name_similarity("", "Ana")


@pytest.mark.parametrize("value", [None, 1, True, ["Ana"], {"name": "Ana"}])
def test_a_name_that_is_not_text_is_never_similar(value):
    assert not name_similarity(value, value)
    assert not name_similarity("Ana", value)


@pytest.mark.parametrize("minimum", [95, -1, 1.01, "0.9", None, True, float("nan")])
def test_a_minimum_that_is_no_number_from_0_to_1_gives_false(minimum):
    assert not name_similarity_at("Ana", "Ana", minimum)


def test_the_minimum_is_the_callers():
    assert name_similarity_at("John Smith", "Jon Smyth", 0.90)
    assert not name_similarity_at("John Smith", "Jon Smyth", 0.95)
    assert name_similarity_at("Ana", "Ana", 1)
