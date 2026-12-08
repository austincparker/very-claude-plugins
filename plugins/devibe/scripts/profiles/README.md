# Voice profiles

`default.json` is the profile the gate loads when `VOICE_PROFILE` is unset. It is a starting point: a short list of tells that are rare in human prose and common in machine drafts. Your own profile replaces it.

## Use your own

```
export VOICE_PROFILE=/path/to/your-profile.json
```

The gate reads that file instead of `default.json`. A missing or corrupt file blocks the call (exit 2) rather than passing prose. The rewrite agent and `final_check.py` do not read a profile; edit `agents/voice.md` and `skills/voice/scripts/final_check.py` if your house style differs.

## Derive it

1. Collect two corpora: your own writing (sent messages, documents) and a model's output on similar tasks.
2. List candidate tells: a phrase, a spelling, a punctuation shape.
3. Count each candidate in both corpora.
4. Keep a candidate only at zero hits in your writing and material hits in the model's. A candidate that appears in your writing teaches you to ignore the gate.
5. Write the survivors as data using the keys in `default.json`: `structural` (enable or disable a rule and set its guidance), `phrases` (regex patterns), `spellings` (a guidance string and patterns).
6. Record the rejected candidates under `rejected` so nobody re-adds them without measuring again.

Guidance strings name the pattern and the fix ("two dashes bracketing an aside. Split the sentence"), not a claim about who wrote the draft.

## Keep it private

Counts, corpus sizes and the phrases you actually use are a record of how you write. Anyone holding them can imitate you, and a list of what you never write tells them what to avoid.

- Store your profile outside this repository and outside any synced or committed folder, such as a private dotfiles location.
- Point `VOICE_PROFILE` at it from your shell profile or a settings `env` entry that stays local.
- Do not copy measurements, per-phrase counts or sample text into `default.json`, an issue or a pull request.
- Run the gate's tests against the bundled profile only: `python3 scripts/test_voice_gate.py`.
