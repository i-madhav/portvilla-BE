# Replace the retiring LLMs with Gemma 4 31B

## Status
Accepted (2026-12-08). Built and verified; uncommitted. The production `updateMany` is owed by the owner.

## Context

LiveKit Inference's model table (checked 2026-12-08) marks two of the four models in our
agent-stack catalog as **deprecated**:

| Catalog id | Retires (OpenAI host) | Retires (Azure host) |
|---|---|---|
| `openai/gpt-4o-mini` | 2027-01-14 | 2027-04-14 |
| `openai/gpt-4.1-mini` | 2027-01-14 | 2027-04-14 |

`gpt-4o-mini` is the default: it is in every preset, so in `DEFAULT_AGENT_STACK`, so in every
new profile and in every stored profile that never left a preset. Once the OpenAI host retires
it, each turn first fails on it and only then falls over to the worker's fallback (agent
decision 0004), adding seconds to every answer.

LiveKit recommends `google/gemma-4-31b-it` as the default LLM for voice agents. It is an
open-weight model that LiveKit hosts itself and tunes for latency, with tool calling (our
`show_slide`) and an EU endpoint. It is **already in the catalog**. It costs $0.40 / $1.20 per
million input / output tokens against gpt-4o-mini's $0.15 / $0.60. At LiveKit's estimate of
3,000 input and 175 output tokens per minute, that is about $0.0014 a minute against $0.0006,
still under a tenth of the agent-session fee ($0.01/min).

The resolver already handles a retired id: `resolveAgentStack` maps any model it cannot find
to the default's, so a visitor never gets a session on a dead model. Two places do not:

- **Saving.** `mergeAgentStack` keeps the stored `llm.model`, then `validateAgentStack`
  rejects it ("is not an available thinking model"). An owner whose profile still says
  `gpt-4o-mini` could not save *any* agent-stack change, even just the language.
- **The dashboard** shows the stored id, which would no longer be one of the options.

## Decision

1. **Catalog** (`profile/domain/agent-stack/catalog.ts`): remove `openai/gpt-4o-mini` and
   `openai/gpt-4.1-mini` from `LLM_MODELS`. Gemma moves to the top and becomes the presets'
   model, which makes it `DEFAULT_AGENT_STACK.llm.model`. Rewrite its description in the
   owner's terms: fast, LiveKit's recommended model for voice. The catalog keeps two thinking
   models, Gemma and Gemini 3.5 Flash.
2. **Saving tolerates a retired id** (`agent-stack.rules.ts`): before `mergeAgentStack`
   applies a patch, any stored STT model, LLM or voice the catalog no longer has is replaced by
   the default's. This is the same rule `resolveAgentStack` already applies at room join, now
   also on the write path. An owner is never blocked by a model we removed, today or at the
   next retirement.
3. **Stored profiles are moved once.** Run against each database after the deploy:

   ```js
   db.profiles.updateMany(
     { "agentStack.llm.model": { $in: ["openai/gpt-4o-mini", "openai/gpt-4.1-mini"] } },
     { $set: { "agentStack.llm.model": "google/gemma-4-31b-it" } }
   )
   ```

   Until it runs, nothing breaks: the resolver serves Gemma and step 2 heals the profile on
   its next save. The update only makes the dashboard show the right value straight away.
   An owner on a preset stays on it, because the preset now says Gemma too.
4. **Tests**: the resolver spec expects Gemma as the default. New cases cover a stored retired
   LLM: it is replaced on merge, and an unrelated patch (language only) now validates.

The worker changes to match in agent decision 0011. Its built-in default becomes Gemma, its
fallback keeps working (Gemma is hosted by LiveKit and Gemini by Google, two independent
hosts), and the eval judge moves to a current model.

## Alternatives Considered

| Option | Pros | Cons |
|--------|------|------|
| **Gemma 4 31B as default; drop both retiring models (chosen)** | LiveKit's recommended voice model, lowest latency, already in the catalog; no OpenAI retirement to chase | ~2× the LLM cost per minute (still ~$0.0014); a different model family, so behaviour must be re-checked (evals) |
| Keep the old models until they retire, only change the default | No surprise for owners who picked them | They break on 2027-01-14 anyway; a second change and a second migration later |
| A current OpenAI model (`gpt-5.4-mini` / `gpt-6-luna`) as default | Same family as today | Reasoning models by default, with unmeasured first-token latency in voice; pricier (`gpt-5.4-mini` $0.75 / $4.50) |
| Gemini 3.5 Flash as default | Already the fallback | $1.50 / $9.00 per million tokens, ~10× Gemma; slower first token than a model tuned for voice |
| Add a current OpenAI option to the catalog now | More choice for owners | No owner has asked; add it with a latency check when one does |
| Migration only, no heal on save | Smaller code change | The next retirement repeats the problem, and any profile written between deploy and migration would be stuck |

## Consequences

- New profiles and every preset run on Gemma. Owners who picked Gemini keep it.
- An owner who chose `gpt-4.1-mini` loses that choice and is moved to Gemma. It was never a
  preset model; production is not visible from here, so the `updateMany`'s counts will say how
  many owners chose either model.
- Owner follow-up: run the `updateMany` above against production (and staging).
- The FE needs no change: the dashboard renders the options from the catalog endpoint.
- Agent decision 0011 must ship with this: both sides name the same default.

## Verification (2026-12-08)

- `pnpm test`: 18 suites, 315 passed. New cases in `agent-stack.rules.spec.ts`: a stored
  `gpt-4o-mini` becomes the default on a language-only save and validates; a retired STT model and
  voice heal the same way; an owner still cannot *send* a removed model; every preset validates.
- `pnpm build` and `tsc --noEmit`: clean.
- Worker side (agent decision 0011): 109 unit tests pass, and the 5 behaviour evals pass on Gemma
  after two fixes found by the first runs. The prompt's English filler rule is now English-only,
  and one eval no longer asks for a word the fixture lacks.
