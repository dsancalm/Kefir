<div align="center"><a href="upstream.md">English</a><span> · </span><strong>Español</strong></div>

# Traer los cambios de Yogurt

Kefir conserva el historial de Yogurt, así que sus cambios llegan con un merge normal.

Preparación, una sola vez en tu copia:

```sh
git remote add upstream https://github.com/FrigadeHQ/yogurt.git
git config merge.ours.driver true   # permite que .gitattributes conserve el README y la LICENSE de Kefir
```

Más o menos cada dos semanas:

```sh
git fetch upstream
git switch -c merge/upstream-$(date +%Y%m%d) main
git merge upstream/main
```

- `README.md`, `README.es.md` y `LICENSE` conservan automáticamente la versión de Kefir.
- Los README traducidos de Yogurt (`README.de.md` y los demás) se eliminaron en Kefir. Si el merge trae alguno de vuelta o da conflicto con alguno, vuelve a quitarlo con `git rm`.
- No subas las etiquetas de Yogurt (`git push --tags`): las versiones de Kefir usan sus propias etiquetas `v*`.
- Abre una pull request; la CI de Kefir tiene que pasar antes de hacer el merge.

## Workflows de GitHub de Yogurt

Los workflows de Yogurt (`ci.yml`, `release.yml`, `preview.yml` y los demás) se quedan en `.github/workflows` para que los merges sigan siendo sencillos, pero están pensados para el repositorio de Yogurt. Desactívalos en la pestaña **Actions** de este repositorio y deja activo solo **Kefir CI**. El más importante es `release.yml`, que se ejecuta con cualquier etiqueta `v*`.

## Ficheros de Yogurt que Kefir cambia

Kefir ejecuta el núcleo de Yogurt (`app/src/main`) en Node puro, sin Electron, con unos pocos cambios pequeños. Si un merge da conflicto en alguno de estos ficheros, coge la versión de Yogurt y vuelve a aplicar el cambio de Kefir:

- `app/src/main/paths.ts`: fuera de Electron, `userDataDir()` es el perfil propio de Kefir (`~/Library/Application Support/Kefir`, `~/.local/share/kefir`).
- `app/src/main/engine.ts` y `app/src/engine/worker.ts`: el motor de notas corre en un `child_process.fork` fuera de Electron (`forkWorker`).
- Los módulos que buscaban en `process.resourcesPath` (`capture.ts`, `calendar.ts`, `vocab.ts`, `notificationBridge.ts`, `asr/server.ts`, `asr/speedCheck.ts`, `mcp/index.ts`) usan en su lugar `inResources()` de `app/src/main/resources.ts`.

Después de un merge, busca usos nuevos que necesiten el mismo cambio: `grep -rn "resourcesPath\|utilityProcess" app/src/main`. Los que quedan en `index.ts` y en el código de ventanas, bandeja, dictado y voces son esperados por ahora. El paso de la CI "Yogurt's core in plain Node" falla si el núcleo de reuniones deja de funcionar sin Electron.
