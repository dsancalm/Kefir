<div align="center"><a href="daemon.md">English</a><span> · </span><strong>Español</strong></div>

# kefird, el daemon de Kefir

`kefird` (`packages/daemon`) ejecuta el núcleo de reuniones de Yogurt sin Electron y lo sirve por un socket local. La [CLI `kefir`](cli.es.md) solo habla con él.

```sh
pnpm -C app native                                    # los helpers nativos, una vez
pnpm -C app exec vite build -c kefir.vite.config.ts   # compila app/out/kefir/kefird.js
node app/out/kefir/kefird.js                          # en primer plano; `kill <pid>` lo para limpiamente
node app/out/kefir/kefird.js install                  # como servicio: launchd (macOS) o systemd --user (Linux)
node app/out/kefir/kefird.js uninstall
```

`YOGURT_FAKE=1` lo ejecuta con los sustitutos de Yogurt para el micro, la llamada y los modelos. `node app/out/kefir/e2e-meeting.js` ejecuta la prueba de principio a fin que pasa la CI de Kefir.

## Qué hace

- **Perfil:** `~/Library/Application Support/Kefir` (macOS) o `~/.local/share/kefir` (Linux), con permisos `0700`. Un solo `kefird` por perfil (`kefird.pid`); un segundo sale con 0.
- **Grabación:** el micro y la llamada con los helpers de Yogurt. Al parar, la grabación se transcribe (nunca en directo) y se escriben las notas. Como en Yogurt, las voces se separan (Hablante 1, 2…) en una sala grabada con un solo micro; en una llamada el otro lado queda como un único hablante hasta que lleguen los nombres de la ventana de la llamada (v1.1).
- **Modelos:** se eligen para el equipo como hace Yogurt y se descargan la primera vez que una grabación los necesita. `status` muestra el progreso. Una descarga fallida se reintenta sola (al cabo de 1 y 5 minutos, y luego cada 10) y en el siguiente `start`. Las descargas usan el `fetch` de Node, sin el soporte de proxy del sistema que tiene Yogurt.
- **Detección de llamadas** (`detect`): `off`, `notify` (por defecto: un aviso cuando empieza una llamada) o `auto` (graba la llamada). La grabación de una llamada (iniciada por `auto`, o con `start` mientras una app de llamadas usa el micro) se para sola cuando la llamada acaba; una iniciada sin llamada en el micro nunca se para sola.
- **Logs:** `logs/kefird.log`, como mucho dos ficheros de 4 MB.
- **Parada:** `SIGTERM`, `SIGINT` o `shutdown` paran la grabación en curso y la guardan; las transcripciones y notas pendientes siguen en el siguiente arranque. Ctrl+C en una terminal también llega al grabador y se pueden perder los últimos segundos: para un `kefird` en primer plano con `kill`. Las grabaciones se conservan, como hace Yogurt por defecto.
- **Actualizaciones:** una vez al día pregunta a GitHub Releases por la última versión de Kefir (`KEFIR_NO_UPDATE_CHECK=1` lo desactiva). La instalación es `kefir update`.

## API

JSON-RPC 2.0 en `kefir.sock` dentro del perfil (permisos `0600`), un mensaje JSON por línea en cada sentido (sin lotes). Errores: código `1` cuando se rechaza la petición (por ejemplo "Already recording") y los códigos negativos de JSON-RPC en el resto. Mientras kefird se para (guardando una grabación) solo responde a `ping`; todo lo demás recibe el código `1` "kefird is stopping" con los datos `{"stopping": true}`, y un kefird arrancado entretanto se va: espera a que el proceso termine antes de arrancarlo otra vez (`kefir daemon stop` lo hace).

| Método | Parámetros | Resultado |
| --- | --- | --- |
| `ping` | | `"pong"` |
| `version` | | versión, Node, plataforma |
| `status` | | grabación, progreso de modelos y del modelo de voces, reuniones en proceso, detección, actualización |
| `start` | `title?`, `mic?` | la reunión iniciada |
| `stop` | `id?` | la reunión parada |
| `list` | `limit?`, `search?` | reuniones, de la más nueva a la más antigua |
| `show` | `id` | la reunión, sus notas y su transcripción |
| `delete` | `id` | borra la reunión y su grabación |
| `devices` | | los micrófonos y el elegido |
| `config.get` | `key?` | `detect`, `mic`, `spoken`, `speakers` |
| `config.set` | `key`, `value` | toda la configuración |
| `backup.export` | `path` (absoluta) | un zip con el formato de backup de Yogurt |
| `backup.import` | `path` (absoluta) | reuniones añadidas y omitidas |
| `update.check` | | la última versión y si es más nueva |
| `doctor` | | los helpers que usa esta compilación y, en un Mac, los permisos de micrófono y de audio de la llamada tal como los tiene kefird |
| `shutdown` | | para limpiamente |
