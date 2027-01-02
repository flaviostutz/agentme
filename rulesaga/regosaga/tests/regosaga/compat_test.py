from regosaga import compat


def test_every_file_is_classified_as_part_of_evaluation_or_not():
    found = {
        path.relative_to(compat.LIBRARY).as_posix()
        for pattern in ("*.py", "*.rego")
        for path in compat.LIBRARY.rglob(pattern)
    }

    assert found == {*compat.EVALUATION_FILES, *compat.OTHER_FILES}
    assert not set(compat.EVALUATION_FILES) & set(compat.OTHER_FILES)
