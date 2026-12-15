<div align="center"><a href="release.md">English</a><span> · </span><strong>Español</strong></div>

# Las versiones publicadas de Kefir

Una versión publicada es un paquete por sistema, con Node.js dentro, más `SHA256SUMS` e `install.sh`, en GitHub Releases:

| Fichero | Qué es |
| --- | --- |
| `kefir-darwin-arm64.tar.gz` | macOS 14.4 o posterior, Apple Silicon |
| `kefir-linux-x64.tar.gz` | Linux x86_64 (glibc 2.39 o posterior: Ubuntu 24.04, Fedora 40) |
| `SHA256SUMS` | el sha256 de los paquetes, que comprueban `install.sh` y `kefir update` |
| `install.sh` | la instalación en una línea del README |

Los nombres no cambian nunca, así que `releases/latest/download/<fichero>` siempre da el más reciente.

## Cómo se publica una

1. Pon la nueva versión en `packages/cli/package.json` y `packages/daemon/package.json` (la misma en los dos) y fusiónalo en `main`.
2. Etiqueta ese commit y sube la etiqueta: `git tag v0.1.0 && git push origin v0.1.0`.
3. **Kefir release** (`.github/workflows/kefir-release.yml`) compila los dos paquetes con todos los helpers, instala y actualiza cada uno de punta a punta (`packages/release/e2e.mjs`) y crea un **borrador** de versión con los cuatro ficheros.
4. Revisa el borrador en GitHub y publícalo. Hasta entonces nadie lo ve: `install.sh` y `kefir update` leen `releases/latest`, que no incluye los borradores.

Una versión con guion, como `0.2.0-beta.1`, es una prerelease: el borrador se marca como tal (al publicarlo, comprueba que sigue marcada la casilla «Set as a pre-release»; aún no está comprobado que publicar la conserve) y GitHub nunca hace «latest» a una prerelease, así que nadie la recibe con `install.sh` ni con `kefir update`. Se instala por su nombre: `kefir update --to 0.2.0-beta.1` sobre un Kefir instalado, o `KEFIR_VERSION=0.2.0-beta.1` con `install.sh`; sus notas lo explican. Una prerelease va antes que su versión final (`0.2.0-beta.1` < `0.2.0`), así que `kefir update` ofrece la `0.2.0` a quien tenga la beta cuando salga.

Ejecutado a mano (Actions → Kefir release → Run workflow) solo compila y adjunta los paquetes a la ejecución. Sin git a mano (desde el móvil, por ejemplo), el paso 2 también se puede hacer ahí: ejecútalo en `main` con **release** marcado y etiqueta ese commit como `v<versión>` (la versión de `packages/cli/package.json`) y crea el borrador como en el paso 3. El `release.yml` de Yogurt también arranca con las etiquetas `v*`, así que tiene que seguir desactivado ([upstream.es.md](upstream.es.md)).

## Qué lleva un paquete

```
kefir-<versión>-<sistema>/
  bin/kefir              el comando: ejecuta app/out/kefir/kefir.js con node/bin/node (packages/release/kefir.sh)
  node/                  Node.js (versión y sha256 fijados en package.mjs) y su licencia
  app/out/kefir/         kefir, kefird y sus procesos auxiliares (app/kefir.vite.config.ts), y LICENSES.txt con
                         las licencias de los paquetes npm que van dentro
  app/node_modules/      las dependencies de app/package.json, solo con los binarios de este sistema
  app/resources/         los helpers, el modelo VAD, el clip de la prueba de velocidad, las licencias (Linux: la lista de palabras)
  Kefir.app/             (macOS) el programa bajo el que corre kefird, para que los permisos sean de Kefir
  kefir-release.json     versión, sistema y commit
  LICENSE, THIRD_PARTY_NOTICES.md, README.md, README.es.md
```

- En macOS `kefir-audio` (la grabadora) y `kefir-mac` se compilan con el `Info.plist` de Kefir (`packages/release/macos`), para que los avisos de permisos puedan hablar de Kefir, y se firman ad hoc como `io.github.dsancalm.kefir.audio-helper` y `io.github.dsancalm.kefir.mac-helper`. macOS pide cada permiso para el proceso *responsable* de lo que graba, no para el helper: lanzado directamente por launchd ese era el Node.js de nodejs.org, cuyo hardened runtime no tiene el entitlement de entrada de audio, así que el micrófono se denegaba sin preguntar (visto en la fase 6; [Configuring the hardened runtime](https://developer.apple.com/documentation/xcode/configuring-the-hardened-runtime), de Apple, dice que con hardened runtime el micrófono necesita ese entitlement). Por eso kefird corre bajo `Kefir.app` (`packages/release/macos/launcher.c`, con `app.plist` como Info.plist): un programa pequeño, firmado ad hoc como `io.github.dsancalm.kefir` sin hardened runtime, que se vuelve a lanzar como responsable de sí mismo y ejecuta node con kefird como hijo, tanto como servicio como con `kefir daemon start`. Los permisos se piden y se guardan para Kefir, y en Ítems de inicio debería salir Kefir (por confirmar en un Mac). `e2e.mjs` comprueba con `launchctl procinfo` que el proceso responsable de kefird es `Kefir.app`. No hay Apple Developer ID: macOS puede volver a pedir los permisos tras una actualización que cambie `Kefir.app`, porque la firma es la de su compilación.
- En Linux se quedan fuera las compilaciones CUDA de node-llama-cpp para el modelo de notas (unos 520 MB); una tarjeta NVIDIA se usa mediante Vulkan.
- `node packages/release/package.mjs` crea el paquete del ordenador en el que se ejecuta, después de `pnpm install`, `pnpm -C app native` y la compilación de Kefir; `node packages/release/e2e.mjs` lo comprueba. La CI de Kefir ejecuta los dos en cada pull request (en Linux con `--partial`, sin whisper-server ni parakeet-server, que no compila).

## Una vez instalado

`install.sh` pone un paquete en `~/.kefir/versions/<versión>`, apunta el enlace `~/.kefir/current` a él y enlaza `~/.local/bin/kefir` a `~/.kefir/current/bin/kefir`. `KEFIR_HOME`, `KEFIR_BIN_DIR` y `KEFIR_VERSION` (para una primera instalación) cambian dónde y qué. Antes comprueba el sistema: macOS 14.4 en Apple Silicon (también desde un shell bajo Rosetta) o Linux x86_64 con glibc 2.39. `kefir update` añade la versión nueva al lado, cambia `current` de una vez y conserva la anterior. El servicio de kefird (`kefir daemon install`) apunta a los ficheros de su versión, por eso `kefir update` lo vuelve a escribir. `kefir update --to <versión>` instala una versión concreta de la misma forma, más nueva o más antigua: una beta, o volver a una versión estable. Antes de volver atrás, kefird guarda una copia de seguridad de las reuniones en `~/.kefir/backups` (se lee con `kefir backup import`), porque una versión anterior puede no leer lo que escribió una más nueva. Para volver sin descargar nada, y sin esa copia: `kefir daemon stop`, después `ln -sfn versions/<versión> ~/.kefir/current` y luego `kefir daemon install` si kefird funciona como servicio (o `kefir daemon start`).
