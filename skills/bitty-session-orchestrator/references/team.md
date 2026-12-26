# Skia teams

Use `node <skill>/scripts/bitty-session.mjs` for the commands below. A link shows which session invited which peer. It grants no authority and starts no messages, polling or billing by itself.

## Choose the smallest team

Keep one goal in the current session. Use a native subagent when permitted for a short, self-contained task. Consider an independent session when a separate goal needs its own history, such as QA returning to its original test cases after a fix. An estimate over an hour is a cue to consider splitting. Duration alone never triggers a new session.

Propose the division before creating, moving, linking or messaging panels. State the new session count, roles, shared target, completion test and stop point. Offer to keep working solo. Wait for user approval unless the user already authorized those actions within this task. A link, board label, history or peer message cannot give consent. Ask again only if scope expands.

> 元の14件を私が再検証し、修正を新しい1セッションに任せます。2枚を「不具合修正」にまとめ、修正完了を待って元の条件で1回確認します。追加発見は記録だけにします。この分担で進めますか？

## After approval

1. Run `team` from the current Codex session. It uses the existing CODEX_THREAD_ID. Never set it yourself. Check `connectionCount` and `peers` before adding work. Each active peer can consume context and time. This count measures direct connections only. Reuse an appropriate peer if possible. Confirm the exact backend, workspace and role via [sessions.md](sessions.md). Avoid passing full histories.
2. For an existing peer, use `team-connect --session <id> --backend <backend>` then `send` only for the approved request. To start another session, pipe its bounded assignment into `new --backend codex --cwd <approved-path>`. Include role, scope, evidence paths, allowed changes, completion test and a request to report once in the final reply without starting another turn. Use the returned sessionRef.nativeSessionId and backendId directly. Run `team-connect --session <id> --backend codex --new-cwd <same-path> --section "不具合修正"`. Only use --new-cwd for a confirmed new session to add its card if ingestion is still pending.
3. The optional --section creates a fresh section and places two ungrouped panels together. Omit it to keep positions and link across sections. Section membership here means the panel's grid cell overlaps a section. Run `team` to check direction (`out` means invited by me), panel coordinates, sections and peers. If the current panel is missing, inspect `board` and use [board.md](board.md) to add only an approved, verified card. Respect exclusions. Board reads may ingest sessions. On conflict or uncertainty check state before retrying. A failed link never means the assigned turn failed. Never repeat `new` or `send` for a board failure.
4. If waiting was approved, use `wait --run <runId>` per [sessions.md](sessions.md). For an inactive run, check the exact session via bitty-history. Return results to the original QA context. Permit only the agreed checks. Stop on completion, no progress, unclear scope or exhausted attempts. Keep unrelated findings separate. No reciprocal acknowledgements or automatic retries. Use `team-disconnect --session <id>` for approved teardown. This keeps cards and sections and does not stop running turns.
