# app

The oO!ps desktop app: a window with the dashboard and trainer screens.

Built with [Tauri](https://tauri.app). The screens are a web page (`index.html`, `src/`) that ships inside the app; `src-tauri/` is the small program that opens the window.

## Status

A shell only: five tabs with placeholders. Nothing is read from osu!lazer yet.

## Safety choices

- The screens ship inside the app and never load pages from a server.
- The window may only do what `src-tauri/capabilities/default.json` lists, which is the minimum.
- There is no update channel. The app will only say when a newer version exists; installing it is done by hand.

## Building

The Windows installer is built on GitHub (see `.github/workflows/build-windows.yml`), started by hand or by pushing a `build-test/...` branch.

To work on the screens alone, in this folder: `npm install`, then `npm run dev` and open the address it prints.
