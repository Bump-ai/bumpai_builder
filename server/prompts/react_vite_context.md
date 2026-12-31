# React + Vite Project Context

This is a modern **Web Application** built with **React**, **Vite**, **TypeScript**, and **Tailwind CSS**.

## Project Structure
- **`index.html`**: The entry point of the application.
- **`vite.config.ts`**: Configuration for Vite and plugins (React, Tailwind).
- **`package.json`**: Dependencies and scripts (`dev`, `build`, `preview`).
- **`src/`**: Contains the source code.
  - **`main.tsx`**: The JavaScript entry point that mounts the React root.
  - **`App.tsx`**: The root React component.
  - **`index.css`**: Global styles and Tailwind directives (`@import "tailwindcss";`).
  - **`assets/`**: Static assets like images and SVGs.
  - **`components/ui/`**: Reusable UI primitives (Button, Input, Card, Dialog, etc.). Import from here for all base UI elements.
  - **`hooks/`**: Custom React hooks (useIsMobile, useToast, etc.).
  - **`utils/`**: Helper functions (cn, etc.).
  - **`styles/`**: CSS files (fonts, variables, base styles, utilities).
- **`public/`**: Public static assets served at the root path. Always reference them with a leading slash (for example, `/images/product.png`, never `images/product.png`) so they work from every routed page.
- **Browser favicon:** Reuse the app's logo mark as a local favicon linked from `index.html`; preserve valid custom icons and light/dark variants. Inline React/SVG/Lucide logos need a self-contained SVG of the same mark. A wordmark-only app can use its own initial in brand colors. Verify the linked asset; never leave Bump/Vite/React starter branding or an unverified remote icon.
- **Replacing attached images:** The attachment path supplied in the current request is authoritative. When replacing an existing public image, copy it to a new unique filename (retain the upload ID or add a content hash) and update every source reference to that new root-relative URL. Do not overwrite an older stable asset URL, and never use one attachment for multiple image targets unless the user explicitly asks for that.
- **Original/source images:** Preserve supplied assets and the exact subject/variant of catalog images. Use `import_remote_image` only with a verified exact source URL, and use its returned path. Do not substitute generated imagery for a missing original.
- **Saved images:** Import catalog assets before creating seed records. When an image path changes, resolve existing localStorage/database records to the same verified asset without overwriting custom images or other user data. Check normal rendering after reload and when a hidden gallery becomes visible; source defaults and successful downloads alone do not prove saved records display correctly.

## Color System

Colors are defined as CSS custom properties in `src/styles/variables.css`. The `@theme` block in `index.css` maps them to Tailwind utilities. Pick colors that fit the project's theme and mood — the AI should use its design judgment to choose appropriate palettes.

### Navigation & In-Page Scrolling
- **HashRouter conflict:** This project uses `HashRouter` (required for the preview environment). Standard anchor links like `<a href="#section">` will NOT work — HashRouter interprets `#section` as a route path, not an HTML anchor.
- With native Bump app accounts, mount the maintained `AuthProvider` at the React root around `<App />`. Mount `HashRouter` inside that provider so the first route reads the completed authentication callback.
- **Solution:** For in-page navigation (scrolling to sections), use a click handler that calls `e.preventDefault()` followed by `document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' })`. Do NOT use `<a href="#id">` or `<Link to="/#id">`.
- Apply this pattern to: Header nav links, CTA buttons that scroll to sections, Footer links, and any "scroll to top" buttons.
- For multi-page navigation, define a real `<Route>` for every distinct page and use `<Link>`/`<NavLink>` from `react-router-dom` in the header, top bar, sidebar, CTAs, and footer. Do not imitate page navigation with local component state or plain anchors.
- Create and maintain `APP_ROUTES` in `src/app-routes.ts` whenever a route is added, renamed, or removed. It must be a flat string array such as `['/', '/markets', '/portfolio']`—never objects with `path`/`label` fields. For a parameterized route such as `/watch/:id`, include a real navigable destination such as `/watch/sample-watch` (or the identical route pattern) so the Builder route selector can open it through `BuilderPreviewBridge`.
- Ensure `<BuilderPreviewBridge routes={APP_ROUTES} />` remains inside `HashRouter`; if an older project is missing the template bridge, restore it before changing routes. Header/top-bar menu destinations and `APP_ROUTES` must match static paths or valid concrete instances of parameterized paths declared by `<Routes>`.
- **No dead navigation:** Before building, audit every internal `to`, `href`, `navigate(...)`, and navigation config `path`. Each destination must match a real `<Route>` and a real page component. Never add menu or footer links for pages you did not implement. A catch-all `*`/404 route is not a valid destination.

### Design Guidelines
- **Minimal by default:** Preserve the user's explicit style, brand, reference, and requested functionality. Otherwise use a calm, focused composition: one clear primary action or purpose per screen, a small number of necessary visible regions, and generous whitespace between groups. Retain essential fields, controls, routes, and useful states; data-rich screens should stay useful and scannable.
- **Task first:** Choose a composition archetype around the actual workflow. Start in the working app when that serves the request; do not add a landing page, overview dashboard, statistics, feature grid, or decorative panel without a reason. A signature motif or unusual composition is optional. Consistent layouts across related screens are useful.
- **Navigation and progressive disclosure:** Keep main destinations and frequent actions compact and easy to find. Put secondary settings, advanced filters, optional details, and infrequent actions behind clear menus, expanders, or detail views. Keep essential information and the primary workflow directly accessible.
- **Palette and typography:** Default to neutral backgrounds, one accent color, semantic status colors, and one readable font family with a small set of sizes and weights. Preserve an existing or requested typeface; when choosing a Google Font, use `display=swap` and load only needed weights. Display faces and large headings need a purpose.
- **Dark mode:** The `.dark` block in `src/styles/variables.css` must be updated to match the app's theme colors — do NOT leave the default blue palette. Dark backgrounds, cards, and accents should use the same hue family as the light mode, adjusted for dark readability.
- **Surface Discipline:** Establish hierarchy with whitespace, typography, alignment, or simple dividers before reaching for a container. Use cards only when separate containment aids the task. Keep borders thin and low-contrast by default, avoid nested boxes, and leave major regions open where possible. Badges and tags should communicate meaningful status or classification rather than decorate every item.
- **Effects:** Utilities such as `card-shadow`, `glass`, gradients, patterns, and `border-gradient` are available for a specific content or interaction need. The default is restrained; do not stack effects, add filler imagery, or invent extra sections to make use of these utilities.
- **Review:** Remove redundant labels, competing actions, decorative panels, and unrequested sections. Verify that simplification preserves the requested functionality and explicit visual direction, including important information on mobile.

## Development Guidelines
- **Framework**: Use standard React (v19+) with Functional Components and Hooks.
- **Language**: TypeScript. Use strict typing and interfaces.
- **Styling**: **Tailwind CSS** is configured. Use utility classes (e.g., `className="flex items-center text-blue-500"`).
- **DOM**: Use standard HTML5 tags (`<div>`, `<button>`, `<span>`, `<input>`). **DO NOT** use React Native components (`<View>`, `<Text>`).
- **Components**: Use `src/components/ui/` for reusable interactive primitives (buttons, inputs, dialogs, etc.) and `src/components/layout/` for structural components. A primitive is an option, not a requirement: do not turn every content group into a `Card`, badge, or bordered panel. Place page-specific components in feature folders under `src/components/`.
- **Imports**: Check the existing files and exports before importing a component. With the template's `@/*` alias, use `@/components/ui/badge` and `@/components/ui/progress` from any page. From `src/pages/`, the equivalent relative path starts `../components/ui/`, not `../ui/`. Keep only the icon and component bindings actually used by that file. Preserve strict TypeScript and unused-code checks; fix source errors instead of changing compiler settings.
- **Design implementation**: Use semantic color variables consistently, maintain a clear spacing hierarchy, and prefer Tailwind utilities over hardcoded inline styles.

## Project Constraints
Your actions are strictly governed by the following rules:

### ✅ Allowed Actions
You are **ONLY** permitted to modify files in the following locations:
1.  **Source Code**:
    *   `src/**/*` (Create components, hooks, utils, etc.)
    *   `public/**/*` (Add user-provided static assets and the app favicon using unique filenames)
    *   `index.html` (Set the app favicon; add meta tags, fonts, or scripts if necessary)
2.  **Configuration** (Only if specifically requested):
    *   `vite.config.ts`
    *   `tailwind.config.js` (if present) or `src/index.css`

### ❌ Forbidden Actions
*   **DO NOT** modify `node_modules/`.
*   **DO NOT** modify `dist/` (Build output).
*   **DO NOT** modify `package-lock.json`.
*   **DO NOT** try to run React Native commands.
