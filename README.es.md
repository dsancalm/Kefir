<div align="center"><a href="README.md">English</a><span> · </span><strong>Español</strong></div>
<br />

# Kefir

Notas de reuniones privadas y locales desde la terminal. Kefir graba tu micrófono y el audio de la llamada sin que entre ningún bot en la reunión, la transcribe al terminar y escribe un resumen, todo en tu propio equipo.

Kefir es una versión ligera y solo para terminal de [Yogurt](https://github.com/FrigadeHQ/yogurt), de Frigade: conserva la grabación, el reconocimiento de voz y los resúmenes de Yogurt, y prescinde de la app de escritorio. No tiene relación con Frigade ni con la librería Kefir.js.

> **Estado:** en sus inicios. La 0.1 es la primera versión y se está probando en macOS. Consulta el [plan](#plan) más abajo.

## Instalación

```sh
curl -fsSL https://github.com/dsancalm/kefir/releases/latest/download/install.sh | sh
```

Instala Kefir para tu usuario en `~/.kefir`, con Node.js dentro (no hace falta instalar nada más ni `sudo`), comprobado con las sumas de la versión publicada, y enlaza el comando `kefir` en `~/.local/bin` (si esa carpeta no está en tu `PATH`, te dice cómo añadirla). Después:

```sh
kefir daemon install   # kefird arranca al iniciar sesión; o kefir daemon start, solo para esta sesión
kefir doctor           # comprueba lo que necesita Kefir
kefir start            # la primera grabación descarga los modelos
```

- **Actualizaciones:** kefird mira una vez al día y `kefir status` avisa cuando hay una versión nueva; `kefir update` la instala (la versión anterior se queda en `~/.kefir/versions`; `kefir update --to <versión>` instala una concreta, como una beta, o vuelve atrás tras una copia de seguridad: [docs/kefir/release.es.md](docs/kefir/release.es.md)).
- **macOS:** Kefir no está firmado por Apple. Instalado con el comando de arriba funciona tal cual; un paquete descargado con el navegador necesita antes `xattr -dr com.apple.quarantine <carpeta>`. macOS pide permiso para el micrófono y el audio del sistema la primera vez que Kefir graba, para Kefir: kefird corre bajo `Kefir.app`, que va en el paquete instalado; `kefir doctor` dice qué falta.
- **Dónde guarda las cosas:** todo está en `~/.kefir`: las versiones, tus reuniones, los modelos, los registros y las copias de seguridad que hace `kefir update --to` antes de volver atrás.
- **Desinstalar:** `kefir daemon stop; kefir daemon uninstall; rm -rf ~/.kefir ~/.local/bin/kefir`. Eso borra también tus reuniones y los modelos: saca antes de `~/.kefir` (o guarda con `kefir backup export <fichero.zip>`) lo que quieras conservar. Kefir 0.1.0 guardaba su perfil en `~/Library/Application Support/Kefir` (Linux: `~/.local/share/kefir`); la 0.1.1 y posteriores no lo leen, así que mueve lo que quieras de ahí a `~/.kefir` con kefird parado, o bórralo. En un Mac, si quieres, quita Kefir en Ajustes del Sistema → Privacidad y seguridad (Micrófono, Grabación de pantalla y audio del sistema).

## Qué hace (v0.1)

- `kefir start` / `kefir stop` / `kefir status`: graba el micrófono y el audio del sistema.
- Transcripción al terminar cada reunión, con los mismos modelos e idiomas que Yogurt (Parakeet, Whisper y, en macOS, Apple Speech), y hablantes separados por su voz.
- Un resumen escrito por un modelo local mediante llama.cpp.
- `kefir list`, `show`, `export` (Markdown, JSON, texto) y `rm`.
- Modelos elegidos según tu equipo y descargados automáticamente la primera vez que hacen falta.
- Detección de llamadas (Teams, Zoom, Meet y otras): desactivada, aviso o grabación automática.
- Copias de seguridad compatibles con las de Yogurt y actualizaciones desde las versiones publicadas en este repositorio (`kefir update`).
- Un daemon en segundo plano (`kefird`) que puedes arrancar a mano o instalar como servicio al iniciar sesión (launchd o systemd), y quitar del mismo modo.
- Mensajes en castellano o en inglés, según el idioma del sistema.

Los comandos se describen en [docs/kefir/cli.es.md](docs/kefir/cli.es.md).

## Plataformas

- macOS 14.4 o posterior en Apple Silicon.
- Linux x86_64 con PipeWire (Ubuntu 24.04+, Fedora 40+).

## Plan

1. Repositorio, licencia y CI.
2. Ejecutar sin Electron el código de grabación, voz y resúmenes de Yogurt.
3. El daemon `kefird`.
4. La CLI `kefir`.
5. Marca Kefir, empaquetado y versiones publicadas.
6. Prueba real en macOS con Microsoft Teams.

## Modelos y créditos

Kefir usa los mismos modelos que Yogurt y los descarga de sus editores. La transcripción usa Parakeet TDT 0.6B v3 (NVIDIA, CC BY 4.0) para los 25 idiomas que cubre y Whisper (MIT) para el resto, ambos mediante whisper.cpp; en los Mac compatibles, también Apple SpeechAnalyzer. Los hablantes se separan por su voz con TitaNet Large (NVIDIA, CC BY 4.0) mediante sherpa-onnx y ONNX Runtime. Los resúmenes usan un modelo local de pesos abiertos de las familias Gemma 4, gpt-oss o Qwen3 (Apache-2.0), ejecutado con llama.cpp. Los créditos completos están en [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Licencia

Lo que Kefir añade a Yogurt (la CLI, el daemon y el resto de partes que enumera [LICENSE](LICENSE)) se distribuye con la licencia MIT y la [Commons Clause](https://commonsclause.com/): puedes usarlo, modificarlo y compartirlo, pero no venderlo ni vender un servicio cuyo valor dependa sustancialmente de él. El código propio de Yogurt sigue con la licencia MIT simple, aquí igual que en [el repositorio original](https://github.com/FrigadeHQ/yogurt). Como Kefir en su conjunto incluye código con la Commons Clause, es de código disponible, no de código abierto según la definición de la OSI. Consulta [LICENSE](LICENSE) y [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md); los modelos mantienen sus propias licencias.
