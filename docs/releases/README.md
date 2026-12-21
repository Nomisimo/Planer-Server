# Releases

Releases legt der Workflow `.github/workflows/release.yml` automatisch an.

So geht ein neues Release:

1. Version in `package.json` hochsetzen (z. B. `0.8.0`).
2. Optional: Release-Notes in `docs/releases/0.8.0.md` schreiben. Fehlt die Datei, nimmt GitHub die Liste der gemergten PRs seit dem letzten Release.
3. Auf `main` mergen. Der Workflow lässt die Tests laufen, legt den Tag `v0.8.0` an und veröffentlicht das Release „Planer-Server 0.8.0“.

Alternativ geht auch ein gepushter Tag `v0.8.0` (muss zur Version in `package.json` passen) oder unter Actions → Release → „Run workflow“ per Hand. Gibt es das Release schon, macht der Workflow nichts.
