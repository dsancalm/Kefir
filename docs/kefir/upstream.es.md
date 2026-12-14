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

- `README.md`, `README.es.md` y `LICENSE` conservan automáticamente la versión de Kefir. Por eso, comprueba si Yogurt ha cambiado su licencia (`git diff $(git merge-base main upstream/main) upstream/main -- LICENSE`, antes de hacer el merge en `main`). Si la ha cambiado, actualiza a mano la parte de la `LICENSE` de Kefir que trata del código de Yogurt.
- Los README traducidos de Yogurt (`README.de.md` y los demás) se eliminaron en Kefir. Si el merge trae alguno de vuelta o da conflicto con alguno, vuelve a quitarlo con `git rm`.
- No subas las etiquetas de Yogurt (`git push --tags`): las versiones de Kefir usan sus propias etiquetas `v*`.
- Abre una pull request; la CI de Kefir tiene que pasar antes de hacer el merge.

## Workflows de GitHub de Yogurt

Los workflows de Yogurt (`ci.yml`, `release.yml`, `preview.yml` y los demás) se quedan en `.github/workflows` para que los merges sigan siendo sencillos, pero están pensados para el repositorio de Yogurt. Desactívalos en la pestaña **Actions** de este repositorio y deja activos solo **Kefir CI** y **Kefir release**. El más importante es `release.yml`, que se ejecuta con cualquier etiqueta `v*`, igual que el `kefir-release.yml` de Kefir ([release.es.md](release.es.md)).

## Ficheros de Yogurt que Kefir cambia

Kefir ejecuta el núcleo de Yogurt (`app/src/main`) en Node puro, sin Electron, con unos pocos cambios pequeños. Si un merge da conflicto en alguno de estos ficheros, coge la versión de Yogurt y vuelve a aplicar el cambio de Kefir:

- `app/src/main/paths.ts`: fuera de Electron, `userDataDir()` es el perfil propio de Kefir (`~/Library/Application Support/Kefir`, `~/.local/share/kefir`).
- `app/src/main/engine.ts` y `app/src/engine/worker.ts`: el motor de notas corre en un `child_process.fork` fuera de Electron (`forkWorker`), cuya salida va al log de kefird.
- `app/src/main/voices/process.ts` y `app/src/main/voices/worker.ts`: la separación de hablantes por voz también corre en un proceso de `forkWorker`, y el worker responde por el canal propio de Node cuando no hay `parentPort`.
- Los módulos que buscaban en `process.resourcesPath` (`capture.ts`, `calendar.ts`, `vocab.ts`, `notificationBridge.ts`, `asr/server.ts`, `asr/speedCheck.ts`, `mcp/index.ts`) usan en su lugar `inResources()` de `app/src/main/resources.ts`.

Después de un merge, busca usos nuevos que necesiten el mismo cambio: `grep -rn "resourcesPath\|utilityProcess" app/src/main`. Los que quedan en `index.ts` y en el código de ventanas, bandeja y dictado son esperados: kefird (`packages/daemon`) no los usa. Los pasos de la CI "Yogurt's core in plain Node" y "kefird records a meeting end to end" fallan si el núcleo de reuniones o el daemon dejan de funcionar sin Electron. kefird monta el núcleo por su cuenta (`packages/daemon/src/core.ts`, un `index.ts` recortado): si un merge cambia cómo `index.ts` monta el núcleo de reuniones (captura, transcripción, voces, notas, setup), lleva el cambio también allí. La CLI (`packages/cli`) reutiliza la exportación Markdown de Yogurt (`shared/exportNotes.ts`) y sus textos en castellano (`shared/locales/es.json`); el paso "kefir CLI end to end" falla si un merge cambia alguno de los dos de una forma que la CLI no espera.

El paquete de Kefir (`packages/release/package.mjs`) vuelve a compilar `yogurt-audio` y `yogurt-mac` con el `Info.plist` propio de Kefir (`packages/release/macos`), con el mismo comando `swiftc` que `app/scripts/native.sh`. Si un merge cambia ese comando, los ficheros Swift de un helper o los textos de permisos de los `Info.plist` de Yogurt, aplica el cambio también allí. El paquete lleva las `dependencies` de app/package.json tal cual: una nueva entra sola, y el empaquetado falla si la compilación importa un paquete que no está entre ellas.
