# Editor setup

`.husk` files are TypeScript apart from two markers, so any editor that highlights TypeScript highlights them well. Associate the extension with TypeScript:

## VS Code (and Cursor, Windsurf, …)

In your user or workspace `settings.json`:

```json
{
  "files.associations": { "*.husk": "typescript" }
}
```

## Neovim / Vim

```lua
-- Neovim (init.lua)
vim.filetype.add({ extension = { husk = "typescript" } })
```

```vim
" Vim (.vimrc)
autocmd BufRead,BufNewFile *.husk setfiletype typescript
```

## JetBrains IDEs

*Settings → Editor → File Types → TypeScript → File name patterns*: add `*.husk`.

## Helix

In `languages.toml`:

```toml
[[language]]
name = "typescript"
file-types = ["ts", "mts", "cts", "husk"]
```

## About editor errors

The TypeScript language server, if it runs on `.husk` files, will underline `[was …]` markers and `…` placeholders as errors, and report missing imports. That's expected: outlines aren't meant to type-check. `husk plan` is the real validator. If the noise bothers you, associate `.husk` with TypeScript only for highlighting (for example, disable TypeScript validation for that file type).

Dedicated editor support is planned: a highlighting extension that understands `[was …]`, and a language server with live `husk plan` diagnostics, go-to-definition into the real code, and a rename action that writes the `[was]` marker for you.
