# Chorus Brand Assets

Official vector and raster logo kit for **Chorus** — four converging muted-blue arcs focusing on a single luminous shared goal, paired with a clean geometric sans-serif wordmark.

## Directory Structure

```text
logo/
├── BRAND_SPEC.md
├── favicon.ico                     # Multi-size ICO (16×16, 32×32, 48×48)
├── svg/                            # Pure vector SVGs (outlined paths, zero font dependency)
│   ├── chorus-logo-dark.svg        # Horizontal lockup, transparent (for dark UI)
│   ├── chorus-logo-dark-bg.svg     # Horizontal lockup, 16:9 on #0D0F12 obsidian
│   ├── chorus-logo-light.svg       # Horizontal lockup, transparent (for light UI/docs)
│   ├── chorus-logo-light-bg.svg    # Horizontal lockup, 16:9 on #FFFFFF white
│   ├── chorus-logo-mono-white.svg  # Single-color white horizontal lockup
│   ├── chorus-logo-mono-black.svg  # Single-color obsidian horizontal lockup
│   ├── chorus-mark-dark.svg        # Standalone square mark, transparent (dark UI)
│   ├── chorus-mark-dark-tile.svg   # Square mark on rounded #0D0F12 tile
│   ├── chorus-mark-light.svg       # Standalone square mark, transparent (light UI)
│   ├── chorus-mark-mono-white.svg  # Standalone single-color white mark
│   ├── chorus-mark-mono-black.svg  # Standalone single-color obsidian mark
│   └── favicon.svg                 # Optically weighted 64×64 SVG favicon
└── png/                            # High-resolution PNG exports
    ├── chorus-logo-dark.png        # 2400×844 transparent
    ├── chorus-logo-dark-bg.png     # 2400×1350 on #0D0F12 (16:9 hero / README)
    ├── chorus-logo-light.png       # 2400×844 transparent
    ├── chorus-logo-light-bg.png    # 2400×1350 on #FFFFFF (16:9 hero / slides)
    ├── chorus-logo-mono-white.png  # 2400×844 transparent
    ├── chorus-logo-mono-black.png  # 2400×844 transparent
    ├── chorus-mark-dark-1024.png   # 1024×1024 transparent
    ├── chorus-mark-dark-bg-1024.png# 1024×1024 on #0D0F12 (avatars / GitHub org)
    ├── chorus-mark-light-1024.png  # 1024×1024 transparent
    ├── apple-touch-icon.png        # 180×180 on #0D0F12
    ├── favicon-48.png              # 48×48 rounded tile
    ├── favicon-32.png              # 32×32 rounded tile
    └── favicon-16.png              # 16×16 rounded tile
```

## Color Tokens

### Dark Mode (Primary)

| Role | Hex |
| :--- | :--- |
| Background (Obsidian) | `#0D0F12` |
| Arc 1 (Outer) | `#3D5678` |
| Arc 2 | `#55759E` |
| Arc 3 | `#7698C2` |
| Arc 4 (Inner) | `#A1BDE0` |
| Focal Dot (Warm Ivory) | `#E5E2DA` |
| Wordmark | `#E6E8EC` |

### Light Mode (Companion)

| Role | Hex |
| :--- | :--- |
| Background | `#FFFFFF` |
| Arc 1 (Outer) | `#9EB8D6` |
| Arc 2 | `#7495BD` |
| Arc 3 | `#4D719E` |
| Arc 4 (Inner) | `#2F4E75` |
| Focal Dot (Deep Slate) | `#141E2B` |
| Wordmark | `#0D0F12` |

## Usage Notes

- **Minimum clear space**: Maintain at least the width of the focal dot around all four sides of the lockup or mark.
- **Small sizes (< 24px)**: Prefer `favicon.svg` or `chorus-mark-dark.svg` (standalone mark without wordmark).
- **Zero font dependencies**: All SVG wordmarks are converted to vector `<path>` outlines so they render identically across browsers, GitHub, Figma, and slide decks.
