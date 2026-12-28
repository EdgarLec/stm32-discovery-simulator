# -*- coding: utf-8 -*-
# Visualisation web d'une STM32F4 Discovery simulee par Renode.
# Adapte de antmicro/renode-board-visualization (Apache-2.0).
#
# Dans le monitor : serveVisualization [port] [config.json] / stopVisualization
# Messages WebSocket (port de la page + 1001) : "TYPE|nom|valeur"

import os
import re
import sys
import json
import time
import urllib
import SimpleHTTPServer
import SocketServer
from threading import Thread, RLock, Lock

import clr
from System import Byte, Convert, Decimal, UInt32
from System.IO import MemoryStream
from Antmicro.Renode.UserInterface import CommandInteractionEater
from Antmicro.Renode.PlatformDescription.UserInterface import PlatformDescriptionMachineExtensions as Platform
from Antmicro.Renode.Peripherals.Miscellaneous import ILed, Button
from Antmicro.Renode.Peripherals.UART import IUART
from Antmicro.Renode.Peripherals.Video import AutoRepaintingVideo
from Antmicro.Renode.Peripherals.Analog import STM32_ADC
from Antmicro.Renode.Peripherals.I2C import BME280
from Antmicro.Renode.Peripherals.GPIOPort import STM32_GPIOPort
from Antmicro.Renode.Peripherals.Input import FT5336
from Antmicro.Renode.Peripherals.Timers import STM32_Timer

WEB_ROOT = os.path.dirname(os.path.realpath(__file__))
if WEB_ROOT not in sys.path:
    sys.path.append(WEB_ROOT)

from websocket_server import WebsocketServer

HOST = "127.0.0.1"
WS_OFFSET = 1001
MACHINE = "discovery"
BOARD_REPL = os.path.join(WEB_ROOT, "board.repl")
DEFAULT_CONFIG = os.path.join(WEB_ROOT, "config.json")
DEMO_CONFIG = os.path.join(WEB_ROOT, "demo", "demo-config.json")
DEMO_ELF = os.path.join(WEB_ROOT, "demo", "demo.elf").replace("\\", "/")


def to_json(obj):
    # json.dumps plante sur les accents dans l'IronPython de Renode
    if obj is None:
        return "null"
    if obj is True:
        return "true"
    if obj is False:
        return "false"
    if isinstance(obj, (int, long)):
        return str(obj)
    if isinstance(obj, float):
        return repr(obj) if obj == obj else "null"
    if isinstance(obj, basestring):
        out = []
        for ch in obj:
            o = ord(ch)
            if ch == '"':
                out.append('\\"')
            elif ch == "\\":
                out.append("\\\\")
            elif o < 0x20 or o > 0x7E:
                out.append("\\u%04x" % o)
            else:
                out.append(ch)
        return '"' + "".join(out) + '"'
    if isinstance(obj, dict):
        return "{" + ", ".join(to_json(unicode(k)) + ": " + to_json(obj[k]) for k in sorted(obj.keys())) + "}"
    if isinstance(obj, (list, tuple)):
        return "[" + ", ".join(to_json(v) for v in obj) + "]"
    return to_json(unicode(obj))


# UM1472, tableau 5
HEADERS = {
    "P1": ["GND", "GND", "VDD", "VDD", "GND", "NRST", "PC1", "PC0", "PC3", "PC2",
           "PA1", "PA0", "PA3", "PA2", "PA5", "PA4", "PA7", "PA6", "PC5", "PC4",
           "PB1", "PB0", "GND", "PB2", "PE7", "PE8", "PE9", "PE10", "PE11", "PE12",
           "PE13", "PE14", "PE15", "PB10", "PB11", "PB12", "PB13", "PB14", "PB15", "PD8",
           "PD9", "PD10", "PD11", "PD12", "PD13", "PD14", "PD15", "NC", "GND", "GND"],
    "P2": ["GND", "GND", "5V", "5V", "3V", "3V", "PH0", "PH1", "PC14", "PC15",
           "PE6", "PC13", "PE4", "PE5", "PE2", "PE3", "PE0", "PE1", "PB8", "PB9",
           "BOOT0", "VDD", "PB6", "PB7", "PB4", "PB5", "PD7", "PB3", "PD5", "PD6",
           "PD3", "PD4", "PD1", "PD2", "PC12", "PD0", "PC10", "PC11", "PA14", "PA15",
           "PA10", "PA13", "PA8", "PA9", "PC8", "PC9", "PC6", "PC7", "GND", "GND"],
}

GPIO_PORTS = [("A", 0x40020000), ("B", 0x40020400), ("C", 0x40020800),
              ("D", 0x40020C00), ("E", 0x40021000), ("H", 0x40021C00)]
EXTI_BASE = 0x40013C00        # IMR +0x00, RTSR +0x08, FTSR +0x0C
NVIC_ISER = 0xE000E100

# Renode cadence les timers a 10 MHz quoi qu'il arrive : on relit les diviseurs dans RCC_CFGR.
RCC_CFGR = 0x40023808
APB1_TIMERS = ("timer2", "timer3", "timer4", "timer5", "timer6", "timer7", "timer12", "timer13", "timer14")
APB2_TIMERS = ("timer1", "timer8", "timer9", "timer10", "timer11")
AHB_DIV = {8: 2, 9: 4, 10: 8, 11: 16, 12: 64, 13: 128, 14: 256, 15: 512}
APB_DIV = {4: 2, 5: 4, 6: 8, 7: 16}

ADC_CHANNELS = {"PA0": 0, "PA1": 1, "PA2": 2, "PA3": 3, "PA4": 4, "PA5": 5, "PA6": 6, "PA7": 7,
                "PB0": 8, "PB1": 9, "PC0": 10, "PC1": 11, "PC2": 12, "PC3": 13, "PC4": 14, "PC5": 15}

# bus -> (broches SCL, broches SDA) et (broches SCK, broches MOSI)
I2C_PINS = {"i2c1": (["PB6", "PB8"], ["PB7", "PB9"]),
            "i2c2": (["PB10"], ["PB11"]),
            "i2c3": (["PA8"], ["PC9"])}
SPI_PINS = {"spi1": (["PA5", "PB3"], ["PA7", "PB5"]),
            "spi2": (["PB10", "PB13"], ["PB15", "PC3"]),
            "spi3": (["PC10", "PB3"], ["PC12", "PB5"])}

BOARD_PINS = {"PA0": "le bouton bleu B1", "PD12": "la LED verte LD4", "PD13": "la LED orange LD3",
              "PD14": "la LED rouge LD5", "PD15": "la LED bleue LD6",
              "PA13": "le débogueur (SWDIO)", "PA14": "le débogueur (SWCLK)",
              "PH0": "l'horloge 8 MHz du ST-LINK", "PH1": "l'horloge 8 MHz du ST-LINK"}
BOARD_LEDS = ("PD12", "PD13", "PD14", "PD15")

TERMINALS = {
    "led": ["A", "K"],
    "button": ["1", "2"],
    "pot": ["VCC", "OUT", "GND"],
    "bme280": ["VCC", "GND", "SCL", "SDA"],
    "st7789": ["GND", "VCC", "SCL", "SDA", "RES", "DC", "BLK"],
    "rgb": ["R", "K", "G", "B"],
    "switch": ["1", "2"],
    "buzzer": ["P", "N"],
    "seg7": ["A", "B", "C", "D", "E", "F", "G", "DP", "COM"],
    "ldr": ["VCC", "OUT", "GND"],
    "tmp36": ["VCC", "OUT", "GND"],
    "touch": ["GND", "VCC", "SCL", "SDA", "RES", "DC", "BLK", "TSCL", "TSDA", "INT"],
}
PREFIX = {"led": "led", "button": "btn", "pot": "pot", "bme280": "bme", "st7789": "lcd",
          "rgb": "rgb", "switch": "sw", "buzzer": "buz", "seg7": "seg", "ldr": "ldr", "tmp36": "tmp", "touch": "tft"}
SCREENS = ("st7789", "touch")
TOUCH_ADDR = "0x38"
ANALOG = ("pot", "ldr", "tmp36")
MULTI_LED = {"rgb": ["R", "G", "B"], "seg7": ["A", "B", "C", "D", "E", "F", "G", "DP"]}

S = {
    "machine": None,
    "config": None,
    "config_path": DEFAULT_CONFIG,
    "resolved": {},
    "signature": None,
    "ws": None,
    "http": None,
    "running": False,
    "lock": RLock(),
    "send_lock": Lock(),
    "videos": {},
    "last_pins": None,
    "status": "arretee",
    "undo": [],
    "redo": [],
}

HISTORY_MAX = 100
# Les curseurs, qui ne passent pas par Annuler / Retablir
LIVE_FIELDS = ("percent", "temperature", "humidity", "lux")


def run(cmd):
    eater = CommandInteractionEater()
    if not monitor.Parse(cmd, eater):
        raise Exception((eater.GetError() or "").strip() or ("commande refusee : " + cmd))
    return eater.GetContents()


def parse_pin(pin):
    m = re.match(r"^P([A-EH])(\d{1,2})$", pin or "")
    if not m:
        raise ValueError("broche invalide : %s" % pin)
    return m.group(1), int(m.group(2))


def is_gpio(name):
    return bool(name) and re.match(r"^P[A-EH]\d{1,2}$", name) is not None


def is_gnd(name):
    return name == "GND"


def is_3v3(name):
    return name in ("VDD", "3V")


def header_name(endpoint):
    # "P1.22" -> "PB0"
    m = re.match(r"^(P[12])\.(\d{1,2})$", endpoint or "")
    if not m or not 1 <= int(m.group(2)) <= 50:
        return None
    return HEADERS[m.group(1)][int(m.group(2)) - 1]


def send_to(client, message):
    with S["send_lock"]:
        try:
            client["handler"].send_message(message)
        except Exception:
            pass


def broadcast(message):
    ws = S["ws"]
    if ws is None:
        return
    with S["send_lock"]:
        for client in list(ws.clients):
            try:
                client["handler"].send_message(message)
            except Exception:
                pass


def set_status(text):
    S["status"] = text
    broadcast("STATUS|sim|" + text)


def load_config(path):
    if not os.path.isfile(path):
        path = DEMO_CONFIG
    try:
        with open(path, "r") as f:
            cfg = json.load(f)
    except Exception:
        cfg = {}
    cfg = normalize_config(cfg)
    if not os.path.isabs(cfg["elf"]):
        cfg["elf"] = os.path.join(os.path.dirname(os.path.abspath(path)), cfg["elf"]).replace("\\", "/")
    return cfg


def normalize_config(cfg):
    if not isinstance(cfg, dict):
        raise ValueError("ce fichier n'est pas un montage")
    cfg.setdefault("elf", DEMO_ELF)
    cfg.setdefault("sysclkHz", 16000000)
    cfg.setdefault("components", [])
    cfg.setdefault("wires", [])
    cfg["components"] = [defaults(c) for c in cfg["components"] if c.get("type") in TERMINALS and "x" in c]
    ids = set(c["id"] for c in cfg["components"])
    cfg["wires"] = [w for w in cfg["wires"] if w.get("from", "").split(".")[0] in ids]
    return cfg


def save_config():
    with open(S["config_path"], "w") as f:
        f.write(to_json(S["config"]))


def component(cid):
    for c in S["config"]["components"]:
        if c["id"] == cid:
            return c
    return None


def defaults(c):
    t = c["type"]
    if t == "led":
        c.setdefault("color", "#ff4d4d")
    elif t == "pot":
        c.setdefault("percent", 50)
    elif t == "bme280":
        c.setdefault("address", "0x76")
        c.setdefault("temperature", 22.5)
        c.setdefault("humidity", 45)
    elif t in SCREENS:
        c.setdefault("height", 240)
    elif t == "ldr":
        c.setdefault("lux", 300)
    elif t == "tmp36":
        c.setdefault("temperature", 22)
    c.setdefault("label", "")
    return c


def analog_raw(c):
    if c["type"] == "pot":
        volts = float(c["percent"]) * 3.3 / 100.0
    elif c["type"] == "ldr":
        volts = float(c["lux"]) / 1000.0 * 3.3
    else:
        volts = 0.5 + float(c["temperature"]) / 100.0   # TMP36
    return int(round(max(0.0, min(3.3, volts)) * 4095 / 3.3))


def new_id(t):
    existing = set(c["id"] for c in S["config"]["components"])
    i = 1
    while "%s%d" % (PREFIX[t], i) in existing:
        i += 1
    return "%s%d" % (PREFIX[t], i)


def new_wire_id():
    existing = set(w["id"] for w in S["config"]["wires"])
    i = 1
    while "w%d" % i in existing:
        i += 1
    return "w%d" % i


class Wiring(object):
    """Etat du cablage pendant la resolution : qui utilise quelle broche, quel bus."""

    def __init__(self, wires):
        self.nets = dict((w["from"], header_name(w["to"])) for w in wires)
        self.owners = {}
        self.spi_owner = {}
        self.i2c_addr = {}

    def pins(self, c, *terminals):
        return [self.nets.get(c["id"] + "." + t) for t in terminals]

    def take(self, pin, label, role):
        """Reserve une broche. Seules les sorties ("out") et les bus ("bus:...") se partagent."""
        for other_role, other in self.owners.get(pin, []):
            if other_role == role and (role == "out" or role.startswith("bus:")):
                continue
            return "%s est déjà utilisée par %s" % (pin, other)
        self.owners.setdefault(pin, []).append((role, label))
        return None

    def take_bus(self, bus, label, *pins):
        for pin in pins:
            error = self.take(pin, label, "bus:" + bus)
            if error:
                return error
        return None


def label_of(c):
    return c.get("label") or c["id"]


def problem(text):
    return {"problem": text}


def board_note(pin, role):
    if pin in BOARD_LEDS and role == "out":
        return "%s pilote aussi %s de la carte : elles s'allumeront ensemble." % (pin, BOARD_PINS[pin])
    if pin == "PA0":
        return "PA0 est aussi reliée au bouton bleu B1 de la carte : les deux agissent sur la même entrée."
    if pin in BOARD_PINS:
        return "Sur une vraie carte, %s sert à %s : évite-la si tu peux." % (pin, BOARD_PINS[pin])
    return None


def i2c_bus(scl, sda):
    for name, (scls, sdas) in I2C_PINS.items():
        if scl in scls and sda in sdas:
            return name
    return None


def spi_bus(sck, mosi):
    for name in sorted(SPI_PINS):       # PB3 / PB5 existent sur SPI1 et SPI3 : SPI1 d'abord
        scks, mosis = SPI_PINS[name]
        if sck in scks and mosi in mosis:
            return name
    return None


def resolve_output(wiring, c, pin):
    return {"problem": wiring.take(pin, label_of(c), "out"),
            "pin": pin, "summary": pin, "note": board_note(pin, "out")}


def resolve_led(wiring, c):
    anode, cathode = wiring.pins(c, "A", "K")
    if not is_gpio(anode):
        return problem("Relie la patte + (anode, la plus longue) à une broche du microcontrôleur")
    if not is_gnd(cathode):
        return problem("Relie la patte - (cathode) à une broche GND")
    return resolve_output(wiring, c, anode)


def resolve_buzzer(wiring, c):
    plus, minus = wiring.pins(c, "P", "N")
    if not is_gpio(plus):
        return problem("Relie la patte + du buzzer à une broche du microcontrôleur")
    if not is_gnd(minus):
        return problem("Relie la patte - du buzzer à une broche GND")
    return resolve_output(wiring, c, plus)


def resolve_multi_led(wiring, c):
    rgb = c["type"] == "rgb"
    legs = MULTI_LED[c["type"]]
    common = wiring.pins(c, "K" if rgb else "COM")[0]
    pins = dict((leg, pin) for leg, pin in zip(legs, wiring.pins(c, *legs)) if pin)

    if not is_gnd(common):
        return problem("Relie %s à une broche GND"
                       % ("la patte commune (la plus longue)" if rgb else "COM (le commun)"))
    if not pins:
        return problem("Relie au moins une couleur (R, G ou B) à une broche du microcontrôleur" if rgb
                       else "Relie les segments (A à G, DP) à des broches du microcontrôleur")
    for leg in sorted(pins):
        if not is_gpio(pins[leg]):
            return problem("%s doit aller à une broche du microcontrôleur, pas à %s" % (leg, pins[leg]))

    error = None
    for leg in sorted(pins):
        error = error or wiring.take(pins[leg], label_of(c), "out")
    r = {"problem": error, "pins": pins,
         "summary": ", ".join("%s=%s" % (leg, pins[leg]) for leg in legs if leg in pins)}
    missing = [leg for leg in legs if leg not in pins]
    if missing:
        r["note"] = "Pas encore relié(s) : %s." % ", ".join(missing)
    return r


def resolve_button(wiring, c):
    pin, other = wiring.pins(c, "1", "2")
    if not is_gpio(pin):
        pin, other = other, pin
    if not is_gpio(pin):
        return problem("Relie une patte du bouton à une broche du microcontrôleur")
    if is_gpio(other):
        return problem("L'autre patte doit aller à GND ou au 3,3 V (VDD / 3V), pas à une broche")
    if not (is_gnd(other) or is_3v3(other)):
        return problem("Relie l'autre patte à GND (bouton actif à l'état bas) ou à VDD / 3V (actif à l'état haut)")
    if pin == "PA0" and is_gnd(other):
        return problem("Sur la carte, PA0 a déjà une résistance qui la tire vers GND (pour le bouton B1) : "
                       "un bouton relié à GND ne changerait rien. Relie plutôt l'autre patte à VDD / 3V.")
    active_low = is_gnd(other)
    return {"problem": wiring.take(pin, label_of(c), "in"),
            "pin": pin, "activeLow": active_low, "note": board_note(pin, "in"),
            "summary": "%s, actif à l'état %s" % (pin, "bas" if active_low else "haut")}


def resolve_analog(wiring, c):
    vcc, out, gnd = wiring.pins(c, "VCC", "OUT", "GND")
    if not is_3v3(vcc):
        return problem("Relie VCC au 3,3 V (VDD ou 3V)"
                       + (" (pas au 5 V : l'ADC n'accepte que 3,3 V)" if vcc == "5V" else ""))
    if not is_gnd(gnd):
        return problem("Relie GND à une broche GND")
    if not is_gpio(out):
        return problem("Relie OUT%s à une entrée analogique (PA0-PA7, PB0, PB1, PC0-PC5)"
                       % (" (le curseur)" if c["type"] == "pot" else ""))
    if out not in ADC_CHANNELS:
        return problem("%s n'est pas une entrée analogique de l'ADC1 : utilise PA0-PA7, PB0, PB1 ou PC0-PC5" % out)
    channel = ADC_CHANNELS[out]
    return {"problem": wiring.take(out, label_of(c), "an"),
            "pin": out, "channel": channel, "note": board_note(out, "an"),
            "summary": "%s (ADC1 canal %d)" % (out, channel)}


def resolve_bme280(wiring, c):
    vcc, gnd, scl, sda = wiring.pins(c, "VCC", "GND", "SCL", "SDA")
    if not is_3v3(vcc):
        return problem("Relie VCC au 3,3 V (VDD ou 3V)")
    if not is_gnd(gnd):
        return problem("Relie GND à une broche GND")
    if i2c_bus(sda, scl):
        return problem("SCL et SDA sont inversés")
    bus = i2c_bus(scl, sda)
    if bus is None:
        return problem("Relie SCL et SDA aux broches d'un même bus I2C : I2C1 = PB6 ou PB8 (SCL) + PB7 ou PB9 (SDA), "
                       "I2C2 = PB10 + PB11, I2C3 = PA8 + PC9")
    key = (bus, c["address"])
    if key in wiring.i2c_addr:
        return problem("L'adresse %s est déjà prise sur %s par %s" % (c["address"], bus.upper(), wiring.i2c_addr[key]))
    error = wiring.take_bus(bus, label_of(c), scl, sda)
    if error is None:
        wiring.i2c_addr[key] = label_of(c)
    return {"problem": error, "bus": bus,
            "summary": "%s (%s / %s), adresse %s" % (bus.upper(), scl, sda, c["address"])}


def resolve_screen(wiring, c):
    vcc, gnd, sck, mosi, dc = wiring.pins(c, "VCC", "GND", "SCL", "SDA", "DC")
    label = label_of(c)
    if not is_3v3(vcc):
        return problem("Relie VCC au 3,3 V (VDD ou 3V)")
    if not is_gnd(gnd):
        return problem("Relie GND à une broche GND")
    bus = spi_bus(sck, mosi)
    if bus is None:
        return problem("Relie SCL (horloge) et SDA (données, MOSI) aux broches d'un même bus SPI : "
                       "SPI1 = PA5 ou PB3 + PA7 ou PB5, SPI2 = PB10 ou PB13 + PB15 ou PC3, SPI3 = PC10 + PC12")
    if bus in wiring.spi_owner:
        return problem("%s a déjà un écran (%s)" % (bus.upper(), wiring.spi_owner[bus]))
    if not is_gpio(dc):
        return problem("Relie DC (données / commande) à une broche du microcontrôleur")
    error = wiring.take_bus(bus, label, sck, mosi) or wiring.take(dc, label, "out")
    if error is None:
        wiring.spi_owner[bus] = label
    return {"problem": error, "bus": bus, "dc": dc, "note": board_note(dc, "out"),
            "summary": "%s (%s / %s), DC sur %s" % (bus.upper(), sck, mosi, dc)}


def resolve_touch(wiring, c):
    r = resolve_screen(wiring, c)
    if r["problem"]:
        return r
    scl, sda, irq = wiring.pins(c, "TSCL", "TSDA", "INT")
    label = label_of(c)
    bus = i2c_bus(scl, sda)
    key = (bus, TOUCH_ADDR)
    if bus is None:
        r["problem"] = ("Relie TSCL et TSDA (le tactile) aux broches d'un même bus I2C : I2C1 = PB6 ou PB8 (SCL) "
                        "+ PB7 ou PB9 (SDA), I2C2 = PB10 + PB11, I2C3 = PA8 + PC9")
    elif key in wiring.i2c_addr:
        r["problem"] = "L'adresse %s est déjà prise sur %s par %s" % (TOUCH_ADDR, bus.upper(), wiring.i2c_addr[key])
    elif not is_gpio(irq):
        r["problem"] = "Relie INT (l'interruption du tactile) à une broche du microcontrôleur"
    else:
        r["problem"] = wiring.take_bus(bus, label, scl, sda) or wiring.take(irq, label, "in")
        if r["problem"] is None:
            wiring.i2c_addr[key] = label
        r.update(tbus=bus, irq=irq, summary=r["summary"] + " ; tactile %s (%s / %s, adresse %s), INT sur %s"
                 % (bus.upper(), scl, sda, TOUCH_ADDR, irq))
    return r


RESOLVERS = {
    "led": resolve_led, "buzzer": resolve_buzzer,
    "rgb": resolve_multi_led, "seg7": resolve_multi_led,
    "button": resolve_button, "switch": resolve_button,
    "pot": resolve_analog, "ldr": resolve_analog, "tmp36": resolve_analog,
    "bme280": resolve_bme280, "st7789": resolve_screen, "touch": resolve_touch,
}


def resolve_all():
    cfg = S["config"]
    wiring = Wiring(cfg["wires"])
    results = {}
    for c in cfg["components"]:
        r = RESOLVERS[c["type"]](wiring, c)
        r["ok"] = r["problem"] is None
        results[c["id"]] = r
    S["resolved"] = results
    return results


def signature():
    parts = []
    for c in S["config"]["components"]:
        r = S["resolved"].get(c["id"], {})
        if r.get("ok"):
            keep = dict((k, v) for k, v in r.items() if k not in ("summary", "problem", "note"))
            keep.update(id=c["id"], type=c["type"], address=c.get("address"), height=c.get("height"))
            parts.append(keep)
    return to_json([S["config"]["elf"], S["config"]["sysclkHz"], parts])


def components_repl():
    lines, outputs = [], {}
    for c in S["config"]["components"]:
        r = S["resolved"].get(c["id"], {})
        if not r.get("ok"):
            continue
        t, cid = c["type"], c["id"]
        if t in ("led", "buzzer"):
            p, n = parse_pin(r["pin"])
            lines += ["%s: Miscellaneous.LED @ gpioPort%s" % (cid, p), ""]
            outputs.setdefault(p, []).append((n, cid))
        elif t in MULTI_LED:
            for leg in sorted(r["pins"]):
                p, n = parse_pin(r["pins"][leg])
                name = "%s_%s" % (cid, leg.lower())
                lines += ["%s: Miscellaneous.LED @ gpioPort%s" % (name, p), ""]
                outputs.setdefault(p, []).append((n, name))
        elif t in ("button", "switch"):
            p, n = parse_pin(r["pin"])
            lines += ["%s: Miscellaneous.Button @ gpioPort%s" % (cid, p),
                      "    invert: %s" % ("true" if r["activeLow"] else "false"),
                      "    -> gpioPort%s@%d" % (p, n), ""]
        elif t == "bme280":
            lines += ["%s: I2C.BME280 @ %s %s" % (cid, r["bus"], c["address"]), ""]
        elif t in SCREENS:
            p, n = parse_pin(r["dc"])
            lines += ["%s: Video.ST7789 @ %s" % (cid, r["bus"]), "    height: %d" % int(c["height"]), ""]
            outputs.setdefault(p, []).append((n, cid))
            if t == "touch":
                ip, inum = parse_pin(r["irq"])
                lines += ["%s_touch: Input.FT5336 @ %s %s" % (cid, r["tbus"], TOUCH_ADDR),
                          "    MaxX: 240", "    MaxY: %d" % int(c["height"]),
                          "    -> gpioPort%s@%d" % (ip, inum), ""]
    for p in sorted(outputs):
        lines.append("gpioPort%s:" % p)
        for n, target in outputs[p]:
            lines.append("    %d -> %s@0" % (n, target))
        lines.append("")
    return "\n".join(lines)


def find(kind, name):
    m = S["machine"]
    if m is None:
        return None
    for p in m.GetPeripheralsOfType[kind]():
        if m.GetLocalName(p) == name:
            return p
    return None


def apply_value(c):
    r = S["resolved"].get(c["id"], {})
    if S["machine"] is None or not r.get("ok"):
        return
    if c["type"] in ANALOG:
        adc = find(STM32_ADC, "adc1")
        if adc is not None:
            adc.FeedSample(UInt32(analog_raw(c)), UInt32(r["channel"]), -1)
    elif c["type"] == "bme280":
        bme = find(BME280, c["id"])
        if bme is not None:
            bme.Temperature = Decimal(float(c["temperature"]))
            bme.Humidity = float(c["humidity"])


def on_led(led, state):
    broadcast("LED|%s|%s" % (S["machine"].GetLocalName(led), state))


def make_uart_handler(name):
    def handler(char):
        broadcast("UART|%s|%s" % (name, chr(char)))
    return handler


def make_button_handler(name):
    def handler(pressed):
        broadcast("BTN|%s|%s" % (name, pressed))
    return handler


def subscribe(m):
    S["videos"] = {}
    S["last_pins"] = None
    for led in m.GetPeripheralsOfType[ILed]():
        led.StateChanged += on_led
    for uart in m.GetPeripheralsOfType[IUART]():
        uart.CharReceived += make_uart_handler(m.GetLocalName(uart))
    for button in m.GetPeripheralsOfType[Button]():
        button.StateChanged += make_button_handler(m.GetLocalName(button))
    for video in m.GetPeripheralsOfType[AutoRepaintingVideo]():
        S["videos"][m.GetLocalName(video)] = {"dev": video, "png": None, "last": 0}


def build_machine():
    with S["lock"]:
        set_status("démarrage")
        # Sans la pause, une machine creee en cours d'emulation ne recoit pas le temps simule.
        try:
            run("pause")
        except Exception:
            pass
        S["machine"] = None
        try:
            run('mach rem "%s"' % MACHINE)
        except Exception:
            pass
        cfg = S["config"]
        resolve_all()
        run('mach create "%s"' % MACHINE)
        m = monitor.Machine
        run("machine LoadPlatformDescription @platforms/boards/stm32f4_discovery-kit.repl")
        Platform.LoadPlatformDescription(m, BOARD_REPL)
        # Renode relie tous les ports a l'EXTI sans le multiplexeur SYSCFG_EXTICR. CubeMX met PC0 a 1
        # (alimentation USB), ce qui bloquerait la ligne 0 pour PA0, PB0...
        m["sysbus.gpioPortC"].Connections[0].Disconnect()
        extra = components_repl()
        if extra.strip():
            Platform.LoadPlatformDescriptionFromString(m, extra)
        run("sysbus.nvic Frequency %d" % int(cfg["sysclkHz"]))
        # 100 MIPS par defaut : les boucles de scrutation ralentissent toute la simulation.
        run("sysbus.cpu PerformanceInMips %d" % max(1, int(cfg["sysclkHz"]) // 1000000))
        apply_timer_clocks(m, S.get("cfgr", 0))
        S["machine"] = m
        S["signature"] = signature()
        for c in cfg["components"]:
            apply_value(c)
        subscribe(m)
        elf = cfg["elf"]
        if not os.path.isfile(elf):
            set_status("programme introuvable : %s" % elf)
            return
        run('sysbus LoadELF "%s"' % elf)
        run("start")
        set_status("en marche")


def rebuild_async():
    def job():
        try:
            build_machine()
        except Exception as e:
            set_status("erreur")
            broadcast("ERROR|sim|%s" % e)
        broadcast("CONFIG|all|" + config_message())
        time.sleep(0.3)
        for message in state_messages():
            broadcast(message)
    Thread(target=job).start()


def config_changed():
    save_config()
    resolve_all()
    if signature() != S["signature"]:
        rebuild_async()
    else:
        broadcast("CONFIG|all|" + config_message())


def config_message():
    cfg = S["config"]
    comps = []
    for c in cfg["components"]:
        d = dict(c)
        d["state"] = S["resolved"].get(c["id"], {"ok": False, "problem": None})
        comps.append(d)
    return to_json({
        "elf": cfg["elf"], "sysclkHz": cfg["sysclkHz"], "components": comps, "wires": cfg["wires"],
        "terminals": TERMINALS, "headers": HEADERS, "boardPins": BOARD_PINS,
        "adcPins": sorted(ADC_CHANNELS.keys()), "status": S["status"],
        "undo": len(S["undo"]), "redo": len(S["redo"]),
        "montage": cfg.get("montage", ""), "montages": list_montages(),
    })


def snapshot():
    cfg = S["config"]
    return json.loads(to_json({"components": cfg["components"], "wires": cfg["wires"],
                               "elf": cfg["elf"], "sysclkHz": cfg["sysclkHz"]}))


def remember():
    S["undo"].append(snapshot())
    del S["undo"][:-HISTORY_MAX]
    S["redo"] = []


def restore(snap):
    cfg = S["config"]
    current = dict((c["id"], c) for c in cfg["components"])
    for c in snap["components"]:
        live = current.get(c["id"])
        if live is not None and live["type"] == c["type"]:
            for field in LIVE_FIELDS:
                if field in live:
                    c[field] = live[field]
    cfg["components"] = snap["components"]
    cfg["wires"] = snap["wires"]
    cfg["elf"] = snap["elf"]
    cfg["sysclkHz"] = snap["sysclkHz"]


def broadcast_history():
    broadcast("HISTORY|all|%d,%d" % (len(S["undo"]), len(S["redo"])))


def montages_dir():
    return os.path.join(os.path.dirname(os.path.abspath(S["config_path"])), "montages")


def montage_name(name):
    name = re.sub(r"[^\w \-]", "", (name or "").strip(), flags=re.UNICODE).strip()[:40]
    if not name:
        raise ValueError("donne un nom au montage (lettres, chiffres, espaces, - ou _)")
    return name


def montage_path(name):
    return os.path.join(montages_dir(), montage_name(name) + ".json")


def list_montages():
    folder = montages_dir()
    if not os.path.isdir(folder):
        return []
    return sorted(f[:-5] for f in os.listdir(folder) if f.lower().endswith(".json"))


def load_into_bench(data, montage):
    remember()
    cfg = S["config"]
    cfg["components"], cfg["wires"] = data["components"], data["wires"]
    cfg["elf"], cfg["sysclkHz"] = data["elf"], data["sysclkHz"]
    cfg["montage"] = montage
    config_changed()


HOME = os.path.expanduser("~")
ELF_ROOTS = [os.path.dirname(WEB_ROOT)] + [os.path.join(HOME, d) for d in ("STM32CubeIDE", "Desktop", "Documents")]
SKIP_DIRS = set(["drivers", "middlewares", "montages", "node_modules", "__pycache__", "appdata"])
MAX_DEPTH = 6


def uploads_dir():
    return os.path.join(os.path.dirname(os.path.abspath(S["config_path"])), "uploads")


def scan_elfs(limit=40, budget=2.0):
    t0, seen, found = time.time(), set(), []
    roots = list(ELF_ROOTS) + [os.path.dirname(S["config"]["elf"]), uploads_dir()]
    for root in roots:
        if not root or not os.path.isdir(root):
            continue
        root = os.path.abspath(root)
        base = root.rstrip("\\/").count(os.sep)
        for dirpath, dirnames, filenames in os.walk(root):
            if time.time() - t0 > budget:
                break
            depth = dirpath.count(os.sep) - base
            dirnames[:] = [] if depth >= MAX_DEPTH else \
                [d for d in dirnames if d.lower() not in SKIP_DIRS and not d.startswith(".")]
            for name in filenames:
                if not name.lower().endswith(".elf"):
                    continue
                path = os.path.join(dirpath, name).replace("\\", "/")
                if path.lower() in seen:
                    continue
                seen.add(path.lower())
                try:
                    st = os.stat(path)
                except OSError:
                    continue
                found.append({"path": path, "name": name, "size": st.st_size, "mtime": st.st_mtime})
    found.sort(key=lambda e: -e["mtime"])
    return found[:limit]


def set_elf(path):
    path = path.replace("\\", "/")
    if not os.path.isfile(path):
        raise ValueError("fichier introuvable : %s" % path)
    if path != S["config"]["elf"]:
        remember()
    S["config"]["elf"] = path
    save_config()
    rebuild_async()


def state_messages():
    m = S["machine"]
    messages = []
    if m is None:
        return messages
    try:
        for led in m.GetPeripheralsOfType[ILed]():
            messages.append("LED|%s|%s" % (m.GetLocalName(led), led.State))
        for button in m.GetPeripheralsOfType[Button]():
            messages.append("BTN|%s|%s" % (m.GetLocalName(button), button.Pressed))
        if S["last_pins"]:
            messages.append("PINS|board|" + S["last_pins"])
        for name, v in S["videos"].items():
            if v["png"]:
                messages.append("FRAME|%s|%d,%d|%s" % (name, v["dev"].Width, v["dev"].Height, v["png"]))
    except Exception:
        pass
    return messages


def to_base64_png(shot):
    stream = shot.ToPng()
    try:
        buffer = MemoryStream()
        stream.CopyTo(buffer)
        return Convert.ToBase64String(buffer.ToArray())
    finally:
        stream.Dispose()


def poll_pins(m):
    parts = []
    bus = m.SystemBus
    for letter, base in GPIO_PORTS:
        parts.append("%s:%x,%x,%x" % (letter, bus.ReadDoubleWord(base), bus.ReadDoubleWord(base + 0x10),
                                      bus.ReadDoubleWord(base + 0x14)))
    parts.append("X:%x,%x,%x" % (bus.ReadDoubleWord(EXTI_BASE), bus.ReadDoubleWord(EXTI_BASE + 0x08),
                                 bus.ReadDoubleWord(EXTI_BASE + 0x0C)))
    parts.append("N:%x,%x,%x" % (bus.ReadDoubleWord(NVIC_ISER), bus.ReadDoubleWord(NVIC_ISER + 4),
                                 bus.ReadDoubleWord(NVIC_ISER + 8)))
    pins = ";".join(parts)
    if pins != S["last_pins"]:
        S["last_pins"] = pins
        broadcast("PINS|board|" + pins)


def poll_screens():
    now = time.time()
    for name, v in S["videos"].items():
        if now - v["last"] < 0.12:
            continue
        v["last"] = now
        shot = v["dev"].TakeScreenshot()
        if shot is None or shot.Width == 0:
            continue
        png = to_base64_png(shot)
        if png != v["png"]:
            v["png"] = png
            broadcast("FRAME|%s|%d,%d|%s" % (name, shot.Width, shot.Height, png))


def timer_clocks(cfgr):
    # Un timer recoit 2 x PCLK des que son bus est divise
    hclk = int(S["config"]["sysclkHz"]) // AHB_DIV.get((cfgr >> 4) & 0xF, 1)
    clocks = []
    for shift in (10, 13):
        div = APB_DIV.get((cfgr >> shift) & 7, 1)
        clocks.append(hclk // div * (1 if div == 1 else 2))
    return clocks


def apply_timer_clocks(m, cfgr):
    apb1, apb2 = timer_clocks(cfgr)
    for timer in m.GetPeripheralsOfType[STM32_Timer]():
        name = m.GetLocalName(timer)
        if name in APB1_TIMERS:
            timer.Frequency = apb1
        elif name in APB2_TIMERS:
            timer.Frequency = apb2
    S["cfgr"] = cfgr


def sync_timers(m):
    cfgr = m.SystemBus.ReadDoubleWord(RCC_CFGR)
    if cfgr and cfgr != S.get("cfgr"):
        apply_timer_clocks(m, cfgr)


def poll_loop():
    while S["running"]:
        time.sleep(0.04)
        m = S["machine"]
        if m is None:
            continue
        for step in (lambda: sync_timers(m), lambda: poll_pins(m), poll_screens):
            try:
                step()
            except Exception:
                pass   # machine en cours de reconstruction


def on_new_client(client, server):
    send_to(client, "CONFIG|all|" + config_message())
    for message in state_messages():
        send_to(client, message)


def clamp(value, low, high):
    return max(low, min(high, value))


def require_component(cid):
    c = component(cid)
    if c is None:
        raise ValueError("composant inconnu : %s" % cid)
    return c


def cmd_button(rest, client):
    name, _, action = rest.partition("|")
    button = find(Button, name)
    if button is None:
        raise ValueError("ce bouton n'est pas branché (vérifie ses fils)")
    if action == "press":
        button.Press()
    elif action == "release":
        button.Release()


def cmd_touch(rest, client):
    cid, action, x, y = rest.split("|")
    touch = find(FT5336, cid + "_touch")
    if touch is None:
        raise ValueError("l'écran tactile n'est pas branché (vérifie ses fils, dont TSCL, TSDA et INT)")
    touch.MoveTo(clamp(int(float(x)), 0, touch.MaxX - 1), clamp(int(float(y)), 0, touch.MaxY - 1))
    if action == "down":
        touch.Press()
    elif action == "up":
        touch.Release()


def cmd_uart_in(rest, client):
    name, _, text = rest.partition("|")
    uart = find(IUART, name)
    if uart is None:
        raise ValueError("liaison série introuvable : %s" % name)
    for ch in text:
        if ord(ch) < 256:
            uart.WriteChar(Byte(ord(ch)))


def cmd_drive(rest, client):
    pin, _, level = rest.partition("|")
    letter, n = parse_pin(pin)
    port = find(STM32_GPIOPort, "gpioPort" + letter)
    if port is None:
        raise ValueError("port introuvable : %s" % letter)
    port.OnGPIO(n, level == "1")


def cmd_set(rest, client):
    cid, field, value = rest.split("|", 2)
    c = require_component(cid)
    t = c["type"]

    if t == "pot" and field == "percent":
        c["percent"] = clamp(float(value), 0.0, 100.0)
    elif t == "bme280" and field in ("temperature", "humidity"):
        c[field] = float(value)
    elif t == "ldr" and field == "lux":
        c["lux"] = clamp(float(value), 0.0, 1000.0)
    elif t == "tmp36" and field == "temperature":
        c["temperature"] = clamp(float(value), -40.0, 125.0)
    elif t == "led" and field == "color" and re.match(r"^#[0-9a-fA-F]{6}$", value):
        c["color"] = value
    elif field == "label":
        remember()
        c["label"] = "".join(ch if ord(ch) < 256 else "?" for ch in value.strip()[:40])
    elif t == "bme280" and field == "address" and value in ("0x76", "0x77"):
        remember()
        c["address"] = value
    elif t in SCREENS and field == "height" and value in ("240", "320"):
        remember()
        c["height"] = int(value)
    else:
        raise ValueError("réglage inconnu : %s.%s" % (cid, field))

    if field in LIVE_FIELDS:
        apply_value(c)
        save_config()
    else:
        config_changed()


def cmd_add(rest, client):
    data = json.loads(rest)
    t = data.get("type")
    if t not in TERMINALS:
        raise ValueError("type de composant inconnu : %s" % t)
    c = defaults({"id": new_id(t), "type": t, "x": int(data.get("x", 40)), "y": int(data.get("y", 40))})
    remember()
    S["config"]["components"].append(c)
    config_changed()


def cmd_move(rest, client):
    cid, x, y = rest.split("|")
    x, y = int(float(x)), int(float(y))
    c = component(cid)
    if c is None or (c["x"], c["y"]) == (x, y):
        return
    remember()
    c["x"], c["y"] = x, y
    save_config()
    broadcast_history()


def cmd_remove(rest, client):
    require_component(rest)
    cfg = S["config"]
    remember()
    cfg["components"] = [c for c in cfg["components"] if c["id"] != rest]
    cfg["wires"] = [w for w in cfg["wires"] if w["from"].split(".")[0] != rest]
    config_changed()


def cmd_wire(rest, client):
    data = json.loads(rest)
    term, to = data.get("from", ""), data.get("to", "")
    cid, _, t = term.partition(".")
    wires = S["config"]["wires"]
    c = component(cid)
    if c is None or t not in TERMINALS[c["type"]]:
        raise ValueError("borne inconnue : %s" % term)
    name = header_name(to)
    if name is None:
        raise ValueError("broche de connecteur inconnue : %s" % to)
    if name == "NC":
        raise ValueError("%s n'est reliée à rien sur la carte (NC)" % to)
    if any(w["from"] == term for w in wires):
        raise ValueError("cette borne est déjà reliée : supprime d'abord son fil")
    remember()
    wires.append({"id": new_wire_id(), "from": term, "to": to})
    config_changed()


def cmd_unwire(rest, client):
    cfg = S["config"]
    if not any(w["id"] == rest for w in cfg["wires"]):
        raise ValueError("fil inconnu : %s" % rest)
    remember()
    cfg["wires"] = [w for w in cfg["wires"] if w["id"] != rest]
    config_changed()


def cmd_undo(rest, client):
    if not S["undo"]:
        raise ValueError("rien à annuler")
    S["redo"].append(snapshot())
    restore(S["undo"].pop())
    config_changed()


def cmd_redo(rest, client):
    if not S["redo"]:
        raise ValueError("rien à rétablir")
    S["undo"].append(snapshot())
    restore(S["redo"].pop())
    config_changed()


def cmd_restart(rest, client):
    rebuild_async()


def cmd_pause(rest, client):
    if S["machine"] is not None:
        run("pause")
        set_status("en pause")


def cmd_resume(rest, client):
    if S["machine"] is not None:
        run("start")
        set_status("en marche")


def cmd_elf(rest, client):
    set_elf(rest.strip().strip('"'))


def cmd_list_elf(rest, client):
    send_to(client, "ELFS|all|" + to_json(scan_elfs()))


def cmd_find_elf(rest, client):
    # Le navigateur ne donne pas le chemin du fichier choisi : on le retrouve par nom, taille et date.
    want = json.loads(rest)
    name = want.get("name", "")
    matches = [e for e in scan_elfs(limit=500, budget=4.0)
               if e["name"].lower() == name.lower() and e["size"] == want.get("size")]
    if not matches:
        send_to(client, "ELFMISSING|all|" + name)
        return
    best = min(matches, key=lambda e: abs(e["mtime"] - float(want.get("mtime", 0))))
    set_elf(best["path"])
    send_to(client, "ELFFOUND|all|" + best["path"])


def cmd_import(rest, client):
    body = rest.partition("|")[2]
    try:
        data = normalize_config(json.loads(body))
    except ValueError:
        raise ValueError("ce fichier n'est pas un montage valide")
    load_into_bench(data, "")


def cmd_preset(rest, client):
    if rest != "demo" or not os.path.isfile(DEMO_CONFIG):
        raise ValueError("exemple inconnu : %s" % rest)
    load_into_bench(load_config(DEMO_CONFIG), "")


def existing_montage(name):
    path = montage_path(name)
    if not os.path.isfile(path):
        raise ValueError("montage introuvable : %s" % name)
    return path


def cmd_save_as(rest, client):
    cfg = S["config"]
    name = montage_name(rest)
    if not os.path.isdir(montages_dir()):
        os.makedirs(montages_dir())
    with open(montage_path(name), "w") as f:
        f.write(to_json(snapshot()))
    cfg["montage"] = name
    save_config()
    broadcast("CONFIG|all|" + config_message())


def cmd_open(rest, client):
    load_into_bench(load_config(existing_montage(rest)), montage_name(rest))


def cmd_delete_montage(rest, client):
    cfg = S["config"]
    os.remove(existing_montage(rest))
    if cfg.get("montage") == montage_name(rest):
        cfg["montage"] = ""
        save_config()
    broadcast("CONFIG|all|" + config_message())


COMMANDS = {
    "BUTTON": cmd_button, "TOUCH": cmd_touch, "UARTIN": cmd_uart_in, "DRIVE": cmd_drive,
    "SET": cmd_set, "ADD": cmd_add, "MOVE": cmd_move, "REMOVE": cmd_remove,
    "WIRE": cmd_wire, "UNWIRE": cmd_unwire, "UNDO": cmd_undo, "REDO": cmd_redo,
    "RESTART": cmd_restart, "PAUSE": cmd_pause, "RESUME": cmd_resume,
    "ELF": cmd_elf, "LISTELF": cmd_list_elf, "FINDELF": cmd_find_elf,
    "IMPORT": cmd_import, "PRESET": cmd_preset,
    "SAVEAS": cmd_save_as, "OPEN": cmd_open, "DELMONTAGE": cmd_delete_montage,
}


def handle(message, client=None):
    kind, _, rest = message.partition("|")
    command = COMMANDS.get(kind)
    if command is not None:
        command(rest, client)


def on_message(client, server, message):
    try:
        handle(message, client)
    except Exception as e:
        send_to(client, "ERROR|page|%s" % e)


class PageHandler(SimpleHTTPServer.SimpleHTTPRequestHandler):
    def translate_path(self, path):
        path = path.split("?", 1)[0].split("#", 1)[0]
        parts = [p for p in path.split("/") if p not in ("", ".", "..")]
        return os.path.join(WEB_ROOT, *parts)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        SimpleHTTPServer.SimpleHTTPRequestHandler.end_headers(self)

    def log_message(self, format, *args):
        pass

    def do_POST(self):
        try:
            path, _, query = self.path.partition("?")
            name = ""
            for part in query.split("&"):
                if part.startswith("name="):
                    name = urllib.unquote(part[5:])
            name = re.sub(r"[^\w.\- ]", "_", os.path.basename(name), flags=re.UNICODE)
            length = int(self.headers.getheader("content-length") or 0)
            if path != "/upload" or not name.lower().endswith(".elf"):
                raise ValueError("seuls les fichiers .elf sont acceptés")
            if not 0 < length <= 64 * 1024 * 1024:
                raise ValueError("fichier vide ou trop gros")
            data = self.rfile.read(length)
            folder = uploads_dir()
            if not os.path.isdir(folder):
                os.makedirs(folder)
            target = os.path.join(folder, name)
            with open(target, "wb") as f:
                f.write(data)
            body, code = to_json({"path": target.replace("\\", "/")}), 200
        except Exception as e:
            body, code = to_json({"error": unicode(e)}), 400
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class PageServer(SocketServer.ThreadingMixIn, SocketServer.TCPServer):
    # Sous Windows, SO_REUSEADDR laisserait un 2e Renode ecouter sur le meme port.
    allow_reuse_address = False
    daemon_threads = True


def start_thread(target):
    t = Thread(target=target)
    t.daemon = True
    t.start()
    return t


def mc_serveVisualization(port=8000, config_path=None):
    if S["http"] is not None:
        print("[vis] deja lancee sur http://localhost:%d" % S["http"].server_address[1])
        return
    port = int(port)
    S["config_path"] = config_path or DEFAULT_CONFIG
    S["config"] = load_config(S["config_path"])

    WebsocketServer.allow_reuse_address = False
    try:
        ws = WebsocketServer(port + WS_OFFSET, host=HOST)
        http = PageServer((HOST, port), PageHandler)
    except Exception as e:
        print("[vis] ports %d/%d deja utilises (un autre Renode avec la visualisation ?) : %s"
              % (port, port + WS_OFFSET, e))
        return
    ws.set_fn_new_client(on_new_client)
    ws.set_fn_message_received(on_message)
    S["ws"] = ws
    start_thread(ws.serve_forever)
    S["http"] = http
    start_thread(http.serve_forever)
    S["running"] = True
    start_thread(poll_loop)

    try:
        build_machine()
    except Exception as e:
        set_status("erreur")
        print("[vis] erreur au demarrage de la carte : %s" % e)
    print("[vis] carte visible sur http://localhost:%d" % port)


def mc_stopVisualization():
    if S["http"] is None:
        print("[vis] pas lancee (utilise serveVisualization 8000)")
        return
    S["running"] = False
    S["http"].shutdown()
    S["http"].server_close()
    S["ws"].close_server()
    S["http"] = None
    S["ws"] = None
    print("[vis] arretee (la simulation continue)")
