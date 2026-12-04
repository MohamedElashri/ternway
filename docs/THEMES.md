# Color themes

Open **Settings → Appearance → Themes** to browse the 30 built-in palettes. Light and Dark
each have their own gallery. Hover over a swatch or focus it with the keyboard to preview
workspace and terminal colors. Select the swatch to use it.

**Theme mode → Follow system** lets you choose a light and a dark palette independently.
In manual mode the light/dark shortcut remembers the last selected theme in each mode.
Ternway Light pairs ZestSSH’s Daylight workspace with its Light terminal palette.
Ternway Dark pairs Graphite with Zest Night. Both use the same orange accent.
Existing installations using either Ternway preset get the updated colors automatically.
The preset IDs stay the same, so manual selections and system-mode preferences still apply.

## Custom themes

Choose the Light or Dark gallery, then select **Create custom theme**. Start from any
preset in that mode. You can edit the workspace background, text and accent, plus the
terminal background, text and 16 ANSI colors. The preview updates as you edit. Select
**Save theme**, then select its swatch to use it. If that swatch is already active,
saving edits applies them immediately.

Ternway saves one custom palette per mode in its main config. The settings
`app-custom-theme-light` and `app-custom-theme-dark` store the base preset and color
overrides as JSON. The theme IDs are `custom-light` and `custom-dark`. You can use them
with `app-theme` in manual mode or with `app-theme-light` and `app-theme-dark` in system mode.

## Terminal colors

Terminal config and profile colors take priority over workspace palette colors. Built-in
theme names also work as terminal-only overrides, for example `theme = GitHub Dark` or
`theme = light:GitHub Light,dark:GitHub Dark`. A user theme file with the same name takes
priority.

Ternway maps palette colors to workspace controls and adjusts text and accents for contrast.
Some ANSI colors from ZestSSH’s Light palette are darkened to retain readability.
The built-in light palettes provide at least 4.5:1 contrast for each of the 16 ANSI colors
against the terminal background. GitHub Light High Contrast provides at least 7:1.

## Sources and licenses

The Ternway Light and Dark defaults adapt [ZestSSH’s Daylight and Graphite themes](https://docs.zestssh.com/features/customization/themes/).

GitHub workspace colors and ANSI palettes are adapted from [GitHub's official VS Code
themes](https://github.com/primer/github-vscode-theme) and the [Primer Primitives
7.10.0](https://www.npmjs.com/package/@primer/primitives/v/7.10.0) dependency pinned by that
repository. Ternway retains its existing Dracula palette.

The additional terminal palettes in `src/app/theme-palettes.json` adapt color values
from the [Ghostty ports in iTerm2 Color Schemes](https://github.com/mbadolato/iTerm2-Color-Schemes/tree/master/ghostty).
Workspace colors and contrast adjustments are Ternway's adaptations.

| Light | Dark | Palette project |
| --- | --- | --- |
| Catppuccin Latte | Catppuccin Mocha | [Catppuccin](https://github.com/catppuccin/catppuccin) |
| Solarized Light | Solarized Dark | [Solarized](https://github.com/altercation/solarized) |
| Gruvbox Light | Gruvbox Dark | [Gruvbox](https://github.com/morhetz/gruvbox) |
| Tokyo Night Day | Tokyo Night | [TokyoNight](https://github.com/folke/tokyonight.nvim) |
| Rosé Pine Dawn | Rosé Pine | [Rosé Pine](https://github.com/rose-pine/rose-pine-palette) |
| Ayu Light | Ayu Mirage | [Ayu](https://github.com/ayu-theme/vscode-ayu) |
| Kanagawa Lotus | Kanagawa Wave | [Kanagawa](https://github.com/rebelot/kanagawa.nvim) |
| Light Owl | Night Owl | [Night Owl](https://github.com/sdras/night-owl-vscode-theme) |
| Everforest Light | Everforest Dark | [Everforest](https://github.com/sainnhe/everforest), [iTerm2 port](https://github.com/icewind/everforest.iterm2) |
| Atom One Light | Atom One Dark | [Atom](https://github.com/atom/atom/tree/master/packages) |

Palette credits and license notices are available in **About Ternway** and in the
[`licenses`](../licenses/) folder. The [Apache 2.0 license text](../THIRD_PARTY_NOTICES.md#rust-bindings-apache-20-license)
also applies to TokyoNight.
