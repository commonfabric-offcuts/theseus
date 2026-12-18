from __future__ import annotations

"""Shared wording for agent Asks to people."""

ASK_A_PERSON = (
    "When you need an answer from a person, ask one question and give two to four choices "
    "and a default. They can always press Other… and write their own."
)

NO_CHOICES_OR_DEFAULT = "No choices or default were supplied; waiting for your response."
NO_CHOICES = "No choices were supplied; waiting for your response."


def open_answer_reason(value):
    return (isinstance(value, str) and 0 < len(value) <= 300 and bool(value.strip())
            and value.strip() not in (NO_CHOICES_OR_DEFAULT, NO_CHOICES))
