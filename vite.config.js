import { defineConfig } from 'vite'

// Local development and root-based hosts keep the default "/" base path.
// GitHub Pages serves the site from /vibe-remix/, so its build sets VITE_BASE.
export default defineConfig({
  base: process.env.VITE_BASE || '/'
})
