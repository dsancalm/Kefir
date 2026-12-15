<div align="center"><a href="cli.md">English</a><span> · </span><strong>Español</strong></div>

# kefir, la línea de comandos de Kefir

`kefir` (`packages/cli`) es la forma de usar Kefir. Solo habla con [kefird](daemon.es.md), el daemon que graba, transcribe y resume. Se instala con `install.sh` (consulta el [README](../../README.es.md#instalación)); desde el repositorio se ejecuta así:

```sh
pnpm -C app native                                    # los helpers nativos, una vez
pnpm -C app exec vite build -c kefir.vite.config.ts   # compila app/out/kefir/kefir.js y kefird.js
alias kefir="node $PWD/app/out/kefir/kefir.js"
kefir daemon start
kefir start --title "Daily"
kefir stop
kefir show <id>
```

## Comandos

| Comando | Qué hace |
| --- | --- |
| `kefir start [--title "Daily"] [--mic <id>]` | Empieza a grabar. La primera grabación descarga los modelos (`kefir status` muestra el progreso). `--mic` se recuerda para las siguientes. |
| `kefir stop` | Para. Después se escriben la transcripción y las notas. |
| `kefir status [--watch]` | Qué hace kefird: la grabación, las descargas de modelos, las reuniones en proceso, la detección de llamadas y si hay versión nueva. `--watch` refresca cada segundo hasta Ctrl+C (con `--json`, una línea JSON por segundo). |
| `kefir list [--limit 20] [--search "presupuesto"]` | Las reuniones, de la más reciente a la más antigua, con el id corto que aceptan los demás comandos. |
| `kefir show <id> [--notes\|--transcript]` | La reunión en Markdown: título, fecha, notas y transcripción; o solo una parte. Si la reunión aún se está procesando, lo dice por stderr. |
| `kefir export <id> --format md\|json\|txt [-o fichero]` | La exportación Markdown de Yogurt, lo mismo en texto plano, o todo en JSON. A la pantalla o a un fichero escrito de una vez. `md` si no se pone `--format`. |
| `kefir rm <id>` | Borra la reunión y su grabación. No se puede deshacer. |
| `kefir devices` | Los micrófonos; `*` marca el elegido. |
| `kefir config get [clave]` / `kefir config set <clave> <valor>` | `detect` (`off`, `notify`, `auto`), `mic` (un id de `kefir devices`, o `auto`), `spoken` (el idioma de las reuniones, como `es`, o `multi`), `speakers` (`on`, `off`). |
| `kefir backup export <fichero.zip>` / `import <fichero.zip>` | Una copia de seguridad en el formato de Yogurt (antes hay que parar la grabación). Es kefird quien lee y escribe el fichero: en un Mac, como servicio puede necesitar acceso a Escritorio, Documentos o Descargas; tu carpeta de inicio siempre funciona. |
| `kefir daemon start\|stop\|status\|logs [-n 100]` | kefird en segundo plano. `start` usa el servicio si está instalado (y arranca kefird a mano si el servicio no se puede arrancar). `stop` vuelve cuando kefird ha guardado la grabación y ha terminado; a un kefird que no responde le envía `SIGTERM`. |
| `kefir daemon install\|uninstall` | kefird como servicio al iniciar sesión: launchd en macOS, `systemd --user` en Linux. Una instalación que falla no deja nada a medias. |
| `kefir update [--check \| --to <versión>]` | Instala la versión más reciente publicada en GitHub sobre un Kefir instalado con `install.sh`: descarga el paquete de este ordenador, lo comprueba con el `SHA256SUMS` de la versión, lo descomprime en `~/.kefir/versions/<versión>` y lo prueba; después cambia `~/.kefir/current` a ella y vuelve a arrancar kefird con ella (reescribiendo su servicio si está instalado como tal). Si falla la descarga, la comprobación o la prueba no cambia nada, y se niega (sale con 1) mientras se graba una reunión. Un kefird instalado como servicio conserva el perfil y los ajustes con que se instaló, salvo que desde la 0.1.1 el perfil es `~/.kefir` (actualizar desde la 0.1.0 no mueve el antiguo: consulta el README). La versión anterior se conserva. `--to <versión>` instala esa versión en su lugar, más nueva o más antigua (una beta, o volver a una estable, después de que kefird guarde una copia de seguridad de las reuniones en `~/.kefir/backups`). `--check` solo pregunta (a través de kefird). Consulta [release.es.md](release.es.md). |
| `kefir doctor` | Revisa Node, el perfil, kefird, los helpers, los permisos de micrófono y de audio de la llamada en macOS, los micrófonos y los modelos, y dice cómo arreglar lo que falle. |
| `kefir --version` | La versión y la licencia de cada modelo que descarga Kefir. |

`<id>` es el id de una reunión, o su principio tal como lo muestra `kefir list` (al menos 4 caracteres) si ninguna otra reunión empieza igual.

## Salida, idioma y códigos de salida

- Todos los comandos aceptan `--json`: la respuesta en JSON por stdout; un error como `{"error":{"message","code"}}` por stderr.
- Los mensajes salen en castellano si el equipo está en español (la lista de idiomas del Mac; en Linux `LC_ALL`, `LC_MESSAGES` o `LANG`) y en inglés en otro caso. Los ficheros exportados usan los encabezados en castellano o inglés de Yogurt.
- Códigos de salida: `0` bien, `1` error (un rechazo como «Ya se está grabando», una línea de comandos incorrecta), `2` kefird no está en marcha, se está parando o no responde a tiempo (30 s; 10 s en `daemon` y `doctor`).

`node app/out/kefir/e2e-cli.js` ejecuta la prueba de principio a fin que pasa la CI de Kefir: la CLI maneja un kefird real en modo simulado.
