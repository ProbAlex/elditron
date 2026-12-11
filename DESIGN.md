# Design system: Elditron

A desktop window for managing save files, at least 960 by 640. Calm and fairly dense: closer to a game's inventory screen than a web page. No hero area, no marketing copy.

## Colour
| Name | Value | Use |
|---|---|---|
| Night | #12110E | window background |
| Stone | #1C1A15 | panels |
| Raised | #26231C | rows on hover, inputs, dialogs |
| Tarnished edge | #3D372A | 1px borders and dividers |
| Parchment | #E8DFC6 | main text |
| Faded ink | #A39A82 | secondary text |
| Erdtree gold | #C9A45C | primary buttons, the active scroll, focus rings |
| Dried blood | #A3463A | delete actions only |

Gold is the only accent. No gradients on text, no glows, no pure black, no purple or blue.

## Type
Headings and body: "Outfit", falling back to system-ui. Numbers (level, play time, sizes, dates): "JetBrains Mono", falling back to monospace. Bundle no web fonts from the network. Sentence case everywhere. Body 14px, headings 18px, weight carries hierarchy.

## Components
- Buttons: 4px corners. Primary is gold fill with Night text. Secondary is a 1px Tarnished edge outline. Press moves 1px down.
- Rows, not cards. Separate with 1px dividers and space.
- Active scroll: 3px gold bar on the left and the word "Active". Never colour alone.
- Empty slot: dashed Tarnished edge row reading "Empty slot".
- Dialogs: Raised background, one primary action, Cancel on the left of it. Destructive confirm uses Dried blood.
- Errors: inline banner above the content with a plain sentence about what happened and what to do.
- Every action is reachable by keyboard and shows a visible focus ring. Drag and drop is an extra, never the only way.

## Layout
Left column (300px): list of scrolls, with "New scroll" and "Import" under it. Right side: the selected scroll's ten slots. "Compare" opens a second scroll beside it so characters can be dragged across. A thin status line at the bottom shows the save location, backup size and whether the game is running.

## Motion
150ms ease-out on hover, dialog entry and row reorder. Transform and opacity only. No looping animation. Respect prefers-reduced-motion.

## Never
Emoji, game artwork or logos, FromSoftware fonts, three equal cards, invented numbers, slogans.
