# STM32F4 Discovery simulator

A web page on top of [Renode](https://renode.io) to wire components to a simulated STM32F4
Discovery board and run real firmware on it. I had no physical board when I started learning the
STM32 HAL, so I run my programs here.

![The board with a few components wired to it](docs/screenshot.png)

You place a component, draw its wires to the P1/P2 header pins, and load a `.elf` built with
STM32CubeIDE. If a wire is wrong (an I2C sensor on the wrong bus, an analog output on a pin with no
ADC channel), the page tells you what to fix.

Available components: LED, RGB LED, button, switch, buzzer, 7-segment display, potentiometer, light
sensor, TMP36, BME280 (I2C), ST7789 display (SPI) and a touchscreen with an FT5336 controller.

The interface and the code comments are in French.

## Run it

You need Renode (tested on Windows). Clone the repository, then in the Renode monitor:

```
include @C:/path/to/stm32-discovery-simulator/discovery.resc
```

Open http://localhost:8000. The first launch loads the demo in `demo/`.

## My programs

`programmes/` contains the exercises I have solved so far, in C with the ST HAL:

| | |
|---|---|
| [01-allumer-led](programmes/01-allumer-led/main.c) | drive an output |
| [02-clignoter](programmes/02-clignoter/main.c) | blink a LED |
| [03-chenillard](programmes/03-chenillard/main.c) | LED chaser |
| [04-deux-rythmes](programmes/04-deux-rythmes/main.c) | two blink rates without `HAL_Delay` |
| [06-compter-appuis](programmes/06-compter-appuis/main.c) | count button presses, edge detection |
| [08-potentiometre](programmes/08-potentiometre/main.c) | read the ADC, print over UART |
| [09-pourcentage-seuil](programmes/09-pourcentage-seuil/main.c) | scaling and threshold |
| [11-feu-tricolore](programmes/11-feu-tricolore/main.c) | traffic light, table-driven state machine |

The numbers match the 18 exercises in the page. Each one checks the program while it runs: pin modes,
timing, UART output, reaction to a button.

## Reference solutions

`solutions/` completes the set with the ten exercises I have not finished on my own yet. These come
from the simulator's answer key, written with AI assistance:
[05 button](solutions/05-lire-un-bouton/main.c),
[07 button interrupt](solutions/07-interruption-bouton/main.c),
[10 thermometer and alarm](solutions/10-thermometre-alarme/main.c),
[12 7-segment display](solutions/12-afficheur-7-segments/main.c),
[13 I2C sensor](solutions/13-capteur-i2c/main.c),
[14 debouncing](solutions/14-anti-rebond/main.c),
[15 timer interrupt](solutions/15-timer-interruption/main.c),
[16 UART commands](solutions/16-commandes-uart/main.c),
[17 SPI display](solutions/17-ecran-spi/main.c) and
[18 touchscreen](solutions/18-ecran-tactile/main.c).

## Build

The peripheral setup in each `main.c` comes from STM32CubeMX, with a few additions in `solutions/`.
The exercise code is between the `USER CODE` markers.

To build one (needs STM32CubeIDE, or `arm-none-eabi-gcc` in the PATH):

```powershell
.\build.ps1 11-feu-tricolore
```

Then pick `build/11-feu-tricolore.elf` in the *Programme* menu.

## How it works

- `vis_discovery.py` runs inside Renode. It turns the wires into a platform description, creates the
  machine, loads the firmware and serves the page. It listens on localhost only.
- `index.html` draws the board and talks to the plugin over a WebSocket.
- `exercices/` holds the exercise texts, their solutions and the checks.

Renode clocks the STM32 timers at a fixed 10 MHz, so the plugin reads the `RCC_CFGR` prescalers and
sets the right frequency. Its FT5336 model returns the same byte on multi-byte reads: read the
registers one at a time.

Renode also has no `SYSCFG_EXTICR` multiplexer: pin n of every port reaches EXTI line n. An output held
high on one port therefore masks the interrupts of the same pin number on the others. CubeMX sets PC0
high on this board, so the plugin disconnects it from line 0.

## Credits

Based on [renode-board-visualization](https://github.com/antmicro/renode-board-visualization) by
Antmicro (Apache-2.0, see `LICENSE`). I replaced the board, the page and the plugin, and kept their
WebSocket server with one fix for large messages.

The simulator and the exercises were built with AI assistance. The programs in `programmes/` are mine.

`Drivers/` comes from ST and Arm, `websocket_server/` is MIT. Their licences are in their own folders
and file headers.
