# Issue 7: how the builder was planned

Issue 7 invites readers to make a present for someone with AI. Before any code was written, the plan for the builder went through nine outside AI reviewers in one day. One model (Claude Opus) wrote and maintained the plan; Grok, Gemini, ChatGPT, Perplexity, Mistral, Qwen, Muse, DeepSeek and Venice each tried to break it, and I answered the questions that were mine to answer.

- `WEEK_PLAN_v13.md`: the final plan. Start with section 00, "FINAL TRUTH". Section 11 is the history of what each reviewer found and what changed.
- `REVIEW_LOG.md`: round by round, what got adopted, rejected or corrected, and my decisions.
- `REVIEW_PROMPT_TEMPLATE.md`: the prompt each reviewer got. Every round is a full review plus a part aimed at that model's strengths.
- `FINAL_READER_REVIEW_PROMPT.md`: the last pass, where every model walks through the builder as one of my readers.
- `AGENTIC_HELPER_JOB_SHEET.md`: the job sheet for the one reviewer that could take actions (Muse), kept on a short leash.

The workflow itself is written up in See / Spec / Send: [The Adversarial Planning Loop](https://github.com/stevenammer/see-spec-send/blob/main/docs/ADVERSARIAL_PLANNING_LOOP.md).

This was published before the builder launched. Some of it will turn out wrong, and the build receipts will land in this folder as it happens.
