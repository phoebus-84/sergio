@AGENTS.md

## In Claude Code

- `.claude/rules/` holds the rules for parts of the tree; each loads when you
  work on the files it names.
- For a question that means reading across many files, hand it to the
  `explorer` agent: it reads, never edits, and answers with `file:line`.
- TypeScript and Python have language servers (`mise install` puts them on
  PATH): look a symbol up by definition and references rather than by grep
  when its name is common. The project turns on Claude Code's plugins for
  them; install them once with `claude plugin install
  typescript-lsp@claude-plugins-official` and
  `pyright-lsp@claude-plugins-official`.
