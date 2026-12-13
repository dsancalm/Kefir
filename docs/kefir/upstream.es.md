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
