/*
 * Demo "composants" pour la STM32F4 Discovery simulee par Renode.
 *
 *  PD12..PD15  LED de la carte : chenillard
 *  PA0         bouton bleu B1  : inverse le sens du chenillard
 *  PA1         potentiometre (ADC1, canal 1) : vitesse du chenillard
 *  PB1         bouton externe (actif a l'etat bas) : pause / reprise
 *  PB0         LED externe : alarme si temperature > 30 C
 *  PB6 / PB9   I2C1 (SCL / SDA) -> capteur BME280 a l'adresse 0x76
 *  PB13 / PB15 SPI2 (SCK / MOSI) + PB2 (D/C) -> ecran ST7789 240x240
 *  PA2 / PA3   USART2 115200 bauds -> messages d'etat
 *
 * Horloge : HSI 16 MHz (reglage par defaut apres reset).
 */
#include "stm32f4xx_hal.h"
#include <stdio.h>
#include <string.h>

UART_HandleTypeDef huart2;
I2C_HandleTypeDef hi2c1;
SPI_HandleTypeDef hspi2;

void SysTick_Handler(void) { HAL_IncTick(); }

/* UART */

static void print(const char *s)
{
    HAL_UART_Transmit(&huart2, (uint8_t *)s, (uint16_t)strlen(s), 100);
}

/* ADC (registres) */

static void adc_init(void)
{
    __HAL_RCC_ADC1_CLK_ENABLE();
    ADC1->CR1 = 0;                    /* resolution 12 bits */
    ADC1->SMPR2 = 7u << (3 * 1);      /* canal 1 : temps d'echantillonnage max */
    ADC1->SQR1 = 0;                   /* 1 seule conversion */
    ADC1->SQR3 = 1;                   /* ... sur le canal 1 (PA1) */
    ADC1->CR2 = ADC_CR2_ADON;         /* allume l'ADC */
}

static uint16_t adc_read(void)
{
    ADC1->CR2 |= ADC_CR2_SWSTART;     /* lance une conversion */
    uint32_t t0 = HAL_GetTick();
    while (!(ADC1->SR & ADC_SR_EOC)) {
        if (HAL_GetTick() - t0 > 10)
            return 0;                 /* pas de reponse */
    }
    return (uint16_t)ADC1->DR;        /* lire DR efface EOC */
}

/* BME280 (I2C) */

#define BME_ADDR (0x76 << 1)          /* la HAL attend l'adresse decalee */

static uint16_t dig_T1, dig_P1;
static int16_t dig_T2, dig_T3, dig_P2, dig_P3, dig_P4, dig_P5, dig_P6, dig_P7, dig_P8, dig_P9;
static uint8_t dig_H1, dig_H3;
static int16_t dig_H2, dig_H4, dig_H5;
static int8_t dig_H6;
static int32_t t_fine;
static int bme_ok;

static int bme_write(uint8_t reg, uint8_t val)
{
    return HAL_I2C_Mem_Write(&hi2c1, BME_ADDR, reg, I2C_MEMADD_SIZE_8BIT, &val, 1, 50) == HAL_OK;
}

static int bme_read(uint8_t reg, uint8_t *buf, uint16_t n)
{
    return HAL_I2C_Mem_Read(&hi2c1, BME_ADDR, reg, I2C_MEMADD_SIZE_8BIT, buf, n, 50) == HAL_OK;
}

static void bme_init(void)
{
    uint8_t id = 0, c[26], h[7];
    char msg[64];

    if (!bme_read(0xD0, &id, 1) || id != 0x60) {
        snprintf(msg, sizeof msg, "BME280 absent (id=0x%02X)\r\n", id);
        print(msg);
        return;
    }
    bme_read(0x88, c, 26);
    bme_read(0xE1, h, 7);
    dig_T1 = (uint16_t)(c[1] << 8 | c[0]);
    dig_T2 = (int16_t)(c[3] << 8 | c[2]);
    dig_T3 = (int16_t)(c[5] << 8 | c[4]);
    dig_P1 = (uint16_t)(c[7] << 8 | c[6]);
    dig_P2 = (int16_t)(c[9] << 8 | c[8]);
    dig_P3 = (int16_t)(c[11] << 8 | c[10]);
    dig_P4 = (int16_t)(c[13] << 8 | c[12]);
    dig_P5 = (int16_t)(c[15] << 8 | c[14]);
    dig_P6 = (int16_t)(c[17] << 8 | c[16]);
    dig_P7 = (int16_t)(c[19] << 8 | c[18]);
    dig_P8 = (int16_t)(c[21] << 8 | c[20]);
    dig_P9 = (int16_t)(c[23] << 8 | c[22]);
    dig_H1 = c[25];
    dig_H2 = (int16_t)(h[1] << 8 | h[0]);
    dig_H3 = h[2];
    dig_H4 = (int16_t)((int8_t)h[3] * 16 | (h[4] & 0x0F));
    dig_H5 = (int16_t)((int8_t)h[5] * 16 | (h[4] >> 4));
    dig_H6 = (int8_t)h[6];

    bme_write(0xF2, 0x01);            /* humidite x1 */
    bme_write(0xF5, 0x00);
    bme_write(0xF4, 0x27);            /* temperature x1, pression x1, mode normal */
    bme_ok = 1;
    print("BME280 detecte (id=0x60)\r\n");
}

/* Formules de compensation de la fiche technique Bosch */
static int32_t bme_temp_x100(int32_t adc_T)
{
    int32_t v1 = ((((adc_T >> 3) - ((int32_t)dig_T1 << 1))) * ((int32_t)dig_T2)) >> 11;
    int32_t v2 = (((((adc_T >> 4) - ((int32_t)dig_T1)) * ((adc_T >> 4) - ((int32_t)dig_T1))) >> 12) *
                  ((int32_t)dig_T3)) >> 14;
    t_fine = v1 + v2;
    return (t_fine * 5 + 128) >> 8;
}

static uint32_t bme_hum_x1024(int32_t adc_H)
{
    int32_t v = t_fine - ((int32_t)76800);
    v = (((((adc_H << 14) - (((int32_t)dig_H4) << 20) - (((int32_t)dig_H5) * v)) + ((int32_t)16384)) >> 15) *
         (((((((v * ((int32_t)dig_H6)) >> 10) * (((v * ((int32_t)dig_H3)) >> 11) + ((int32_t)32768))) >> 10) +
            ((int32_t)2097152)) * ((int32_t)dig_H2) + 8192) >> 14));
    v = (v - (((((v >> 15) * (v >> 15)) >> 7) * ((int32_t)dig_H1)) >> 4));
    if (v < 0) v = 0;
    if (v > 419430400) v = 419430400;
    return (uint32_t)(v >> 12);       /* Q22.10 %RH */
}

/* Temperature en 0,1 C et humidite en 0,1 %.
 * (La pression n'est pas lue : le modele BME280 de Renode la code avec une
 *  resolution d'environ 64 hPa, inutilisable.) */
static int bme_measure(int32_t *t10, int32_t *h10)
{
    uint8_t d[8];
    if (!bme_ok || !bme_read(0xF7, d, 8))   /* F7..F9 pression, FA..FC temp., FD..FE hum. */
        return 0;
    int32_t adc_T = (int32_t)((d[3] << 12) | (d[4] << 4) | (d[5] >> 4));
    int32_t adc_H = (int32_t)((d[6] << 8) | d[7]);
    int32_t t = bme_temp_x100(adc_T);
    *t10 = (t >= 0 ? t + 5 : t - 5) / 10;
    *h10 = (int32_t)((bme_hum_x1024(adc_H) * 10 + 512) / 1024);
    return 1;
}

/* Ecran ST7789 (SPI) */

#define LCD_W 240
#define LCD_H 240
#define DC_PORT GPIOB
#define DC_PIN  GPIO_PIN_2

#define BLACK  0x0000
#define WHITE  0xFFFF
#define RED    0xF800
#define GREEN  0x07E0
#define BLUE   0x001F
#define YELLOW 0xFFE0
#define CYAN   0x07FF
#define ORANGE 0xFD20
#define GRAY   0x8410
#define NAVY   0x0010
#define DARK   0x2124

static void lcd_cmd(uint8_t c)
{
    HAL_GPIO_WritePin(DC_PORT, DC_PIN, GPIO_PIN_RESET);   /* D/C = 0 : commande */
    HAL_SPI_Transmit(&hspi2, &c, 1, 10);
}

static void lcd_data(const uint8_t *d, uint16_t n)
{
    HAL_GPIO_WritePin(DC_PORT, DC_PIN, GPIO_PIN_SET);     /* D/C = 1 : donnees */
    HAL_SPI_Transmit(&hspi2, (uint8_t *)d, n, 100);
}

static void lcd_window(uint16_t x0, uint16_t y0, uint16_t x1, uint16_t y1)
{
    uint8_t col[4] = { x0 >> 8, x0 & 0xFF, x1 >> 8, x1 & 0xFF };
    uint8_t row[4] = { y0 >> 8, y0 & 0xFF, y1 >> 8, y1 & 0xFF };
    lcd_cmd(0x2A); lcd_data(col, 4);  /* CASET : colonnes */
    lcd_cmd(0x2B); lcd_data(row, 4);  /* RASET : lignes */
    lcd_cmd(0x2C);                    /* RAMWR : les pixels suivent */
}

static void lcd_fill(uint16_t x, uint16_t y, uint16_t w, uint16_t h, uint16_t color)
{
    static uint8_t line[2 * LCD_W];
    if (w == 0 || h == 0) return;
    for (uint16_t i = 0; i < w; i++) {
        line[2 * i] = color >> 8;
        line[2 * i + 1] = color & 0xFF;
    }
    lcd_window(x, y, x + w - 1, y + h - 1);
    for (uint16_t r = 0; r < h; r++)
        lcd_data(line, 2 * w);
}

static void lcd_init(void)
{
    uint8_t v;
    lcd_cmd(0x01); HAL_Delay(5);      /* SWRESET */
    lcd_cmd(0x11); HAL_Delay(5);      /* SLPOUT : sortie de veille */
    lcd_cmd(0x3A); v = 0x55; lcd_data(&v, 1);   /* COLMOD : 16 bits par pixel */
    lcd_cmd(0x36); v = 0x00; lcd_data(&v, 1);   /* MADCTL : orientation */
    lcd_cmd(0x29);                    /* DISPON : affichage allume */
}

/* Police 5x7 : une colonne par octet, bit 0 en haut */
static const uint8_t *glyph(char c)
{
    static const uint8_t sp[5] = {0}, dot[5] = {0x00,0x60,0x60,0x00,0x00},
        col[5] = {0x00,0x36,0x36,0x00,0x00}, dash[5] = {0x08,0x08,0x08,0x08,0x08},
        pct[5] = {0x23,0x13,0x08,0x64,0x62};
    static const uint8_t dig[10][5] = {
        {0x3E,0x51,0x49,0x45,0x3E},{0x00,0x42,0x7F,0x40,0x00},{0x42,0x61,0x51,0x49,0x46},
        {0x21,0x41,0x45,0x4B,0x31},{0x18,0x14,0x12,0x7F,0x10},{0x27,0x45,0x45,0x45,0x39},
        {0x3C,0x4A,0x49,0x49,0x30},{0x01,0x71,0x09,0x05,0x03},{0x36,0x49,0x49,0x49,0x36},
        {0x06,0x49,0x49,0x29,0x1E}};
    static const uint8_t up[26][5] = {
        {0x7E,0x11,0x11,0x11,0x7E},{0x7F,0x49,0x49,0x49,0x36},{0x3E,0x41,0x41,0x41,0x22},
        {0x7F,0x41,0x41,0x22,0x1C},{0x7F,0x49,0x49,0x49,0x41},{0x7F,0x09,0x09,0x09,0x01},
        {0x3E,0x41,0x49,0x49,0x7A},{0x7F,0x08,0x08,0x08,0x7F},{0x00,0x41,0x7F,0x41,0x00},
        {0x20,0x40,0x41,0x3F,0x01},{0x7F,0x08,0x14,0x22,0x41},{0x7F,0x40,0x40,0x40,0x40},
        {0x7F,0x02,0x0C,0x02,0x7F},{0x7F,0x04,0x08,0x10,0x7F},{0x3E,0x41,0x41,0x41,0x3E},
        {0x7F,0x09,0x09,0x09,0x06},{0x3E,0x41,0x51,0x21,0x5E},{0x7F,0x09,0x19,0x29,0x46},
        {0x46,0x49,0x49,0x49,0x31},{0x01,0x01,0x7F,0x01,0x01},{0x3F,0x40,0x40,0x40,0x3F},
        {0x1F,0x20,0x40,0x20,0x1F},{0x3F,0x40,0x38,0x40,0x3F},{0x63,0x14,0x08,0x14,0x63},
        {0x07,0x08,0x70,0x08,0x07},{0x61,0x51,0x49,0x45,0x43}};
    if (c >= '0' && c <= '9') return dig[c - '0'];
    if (c >= 'a' && c <= 'z') c -= 32;
    if (c >= 'A' && c <= 'Z') return up[c - 'A'];
    if (c == '.') return dot;
    if (c == ':') return col;
    if (c == '-') return dash;
    if (c == '%') return pct;
    return sp;
}

static void lcd_text(uint16_t x, uint16_t y, const char *s, uint16_t fg, uint16_t bg, uint8_t k)
{
    static uint8_t line[2 * 6 * 4];   /* une ligne d'un caractere, echelle max 4 */
    for (; *s; s++, x += 6 * k) {
        const uint8_t *g = glyph(*s);
        lcd_window(x, y, x + 6 * k - 1, y + 8 * k - 1);
        for (uint16_t py = 0; py < 8 * k; py++) {
            for (uint16_t px = 0; px < 6 * k; px++) {
                uint8_t cx = px / k, cy = py / k;
                uint16_t c = (cx < 5 && (g[cx] >> cy) & 1) ? fg : bg;
                line[2 * px] = c >> 8;
                line[2 * px + 1] = c & 0xFF;
            }
            lcd_data(line, 2 * 6 * k);
        }
    }
}

/* Initialisations HAL */

void HAL_UART_MspInit(UART_HandleTypeDef *h)
{
    GPIO_InitTypeDef g = {0};
    __HAL_RCC_USART2_CLK_ENABLE();
    __HAL_RCC_GPIOA_CLK_ENABLE();
    g.Pin = GPIO_PIN_2 | GPIO_PIN_3;
    g.Mode = GPIO_MODE_AF_PP;
    g.Alternate = GPIO_AF7_USART2;
    HAL_GPIO_Init(GPIOA, &g);
    (void)h;
}

void HAL_I2C_MspInit(I2C_HandleTypeDef *h)
{
    GPIO_InitTypeDef g = {0};
    __HAL_RCC_GPIOB_CLK_ENABLE();
    g.Pin = GPIO_PIN_6 | GPIO_PIN_9;
    g.Mode = GPIO_MODE_AF_OD;
    g.Pull = GPIO_PULLUP;
    g.Alternate = GPIO_AF4_I2C1;
    HAL_GPIO_Init(GPIOB, &g);
    __HAL_RCC_I2C1_CLK_ENABLE();
    (void)h;
}

void HAL_SPI_MspInit(SPI_HandleTypeDef *h)
{
    GPIO_InitTypeDef g = {0};
    __HAL_RCC_SPI2_CLK_ENABLE();
    __HAL_RCC_GPIOB_CLK_ENABLE();
    g.Pin = GPIO_PIN_13 | GPIO_PIN_15;
    g.Mode = GPIO_MODE_AF_PP;
    g.Speed = GPIO_SPEED_FREQ_VERY_HIGH;
    g.Alternate = GPIO_AF5_SPI2;
    HAL_GPIO_Init(GPIOB, &g);
    (void)h;
}

static void gpio_init(void)
{
    GPIO_InitTypeDef g = {0};
    __HAL_RCC_GPIOA_CLK_ENABLE();
    __HAL_RCC_GPIOB_CLK_ENABLE();
    __HAL_RCC_GPIOD_CLK_ENABLE();

    g.Pin = GPIO_PIN_12 | GPIO_PIN_13 | GPIO_PIN_14 | GPIO_PIN_15;   /* LED de la carte */
    g.Mode = GPIO_MODE_OUTPUT_PP;
    HAL_GPIO_Init(GPIOD, &g);

    g.Pin = GPIO_PIN_0 | GPIO_PIN_2;  /* PB0 LED externe, PB2 D/C de l'ecran */
    HAL_GPIO_Init(GPIOB, &g);

    g.Pin = GPIO_PIN_0;               /* PA0 bouton bleu (resistance de tirage sur la carte) */
    g.Mode = GPIO_MODE_INPUT;
    g.Pull = GPIO_NOPULL;
    HAL_GPIO_Init(GPIOA, &g);

    g.Pin = GPIO_PIN_1;               /* PB1 bouton externe, actif a l'etat bas */
    g.Pull = GPIO_PULLUP;
    HAL_GPIO_Init(GPIOB, &g);

    g.Pin = GPIO_PIN_1;               /* PA1 entree analogique du potentiometre */
    g.Mode = GPIO_MODE_ANALOG;
    g.Pull = GPIO_NOPULL;
    HAL_GPIO_Init(GPIOA, &g);
}

static void periph_init(void)
{
    huart2.Instance = USART2;
    huart2.Init.BaudRate = 115200;
    huart2.Init.WordLength = UART_WORDLENGTH_8B;
    huart2.Init.StopBits = UART_STOPBITS_1;
    huart2.Init.Parity = UART_PARITY_NONE;
    huart2.Init.Mode = UART_MODE_TX_RX;
    huart2.Init.HwFlowCtl = UART_HWCONTROL_NONE;
    huart2.Init.OverSampling = UART_OVERSAMPLING_16;
    HAL_UART_Init(&huart2);

    hi2c1.Instance = I2C1;
    hi2c1.Init.ClockSpeed = 100000;
    hi2c1.Init.DutyCycle = I2C_DUTYCYCLE_2;
    hi2c1.Init.OwnAddress1 = 0;
    hi2c1.Init.AddressingMode = I2C_ADDRESSINGMODE_7BIT;
    hi2c1.Init.DualAddressMode = I2C_DUALADDRESS_DISABLE;
    hi2c1.Init.GeneralCallMode = I2C_GENERALCALL_DISABLE;
    hi2c1.Init.NoStretchMode = I2C_NOSTRETCH_DISABLE;
    HAL_I2C_Init(&hi2c1);

    hspi2.Instance = SPI2;
    hspi2.Init.Mode = SPI_MODE_MASTER;
    hspi2.Init.Direction = SPI_DIRECTION_2LINES;
    hspi2.Init.DataSize = SPI_DATASIZE_8BIT;
    hspi2.Init.CLKPolarity = SPI_POLARITY_LOW;
    hspi2.Init.CLKPhase = SPI_PHASE_1EDGE;
    hspi2.Init.NSS = SPI_NSS_SOFT;
    hspi2.Init.BaudRatePrescaler = SPI_BAUDRATEPRESCALER_2;
    hspi2.Init.FirstBit = SPI_FIRSTBIT_MSB;
    hspi2.Init.TIMode = SPI_TIMODE_DISABLE;
    hspi2.Init.CRCCalculation = SPI_CRCCALCULATION_DISABLE;
    HAL_SPI_Init(&hspi2);
}

/* Affichage */

static void fmt_x10(char *out, size_t n, int32_t v)   /* 253 -> "25.3" */
{
    int32_t a = v < 0 ? -v : v;
    snprintf(out, n, "%s%ld.%ld", v < 0 ? "-" : "", (long)(a / 10), (long)(a % 10));
}

static void screen_static(void)
{
    lcd_fill(0, 0, LCD_W, LCD_H, DARK);
    lcd_fill(0, 0, LCD_W, 30, NAVY);
    lcd_text(8, 7, "STM32 DEMO", WHITE, NAVY, 2);
    lcd_text(10, 42, "POT", GRAY, DARK, 2);
    lcd_fill(10, 64, 220, 18, GRAY);
    lcd_text(10, 100, "TEMP", GRAY, DARK, 2);
    lcd_text(10, 130, "HUM", GRAY, DARK, 2);
    lcd_text(10, 160, "PB0", GRAY, DARK, 2);
}

/* On ne redessine que ce qui a change : chaque pixel envoye en SPI coute du temps. */
static void screen_update(uint16_t pot, int has_bme, int32_t t10, int32_t h10, int alarm,
                          int paused, int dir)
{
    static int first = 1, last_pct = -1, last_state = -1, last_bme = -1, last_alarm = -1;
    static int32_t last_t = 0x7FFFFFFF, last_h = 0x7FFFFFFF;
    char buf[24], v[12];
    int pct = (int)((pot * 100u + 2047u) / 4095u);

    if (first || pct != last_pct) {
        uint16_t w = (uint16_t)(pct * 216 / 100);
        snprintf(buf, sizeof buf, "%3d%%", pct);
        lcd_text(160, 42, buf, WHITE, DARK, 2);
        lcd_fill(12, 66, w, 14, GREEN);
        lcd_fill(12 + w, 66, 216 - w, 14, BLACK);
        last_pct = pct;
    }

    if (first || has_bme != last_bme) {
        if (!has_bme)
            lcd_text(90, 100, "ABSENT    ", GRAY, DARK, 2);
        last_bme = has_bme;
        last_t = last_h = 0x7FFFFFFF;
    }
    if (has_bme && t10 != last_t) {
        fmt_x10(v, sizeof v, t10); snprintf(buf, sizeof buf, "%s C   ", v);
        lcd_text(90, 100, buf, t10 > 300 ? RED : YELLOW, DARK, 2);
        last_t = t10;
    }
    if (has_bme && h10 != last_h) {
        fmt_x10(v, sizeof v, h10); snprintf(buf, sizeof buf, "%s %%   ", v);
        lcd_text(90, 130, buf, CYAN, DARK, 2);
        last_h = h10;
    }
    if (first || alarm != last_alarm) {
        lcd_text(90, 160, alarm ? "ALARME" : "OK    ", alarm ? RED : GREEN, DARK, 2);
        last_alarm = alarm;
    }

    int state = paused ? 0 : (dir > 0 ? 1 : 2);
    if (first || state != last_state) {
        lcd_text(10, 205, state == 0 ? "PAUSE " : (state == 1 ? "SENS +" : "SENS -"),
                 state == 0 ? RED : GREEN, DARK, 2);
        last_state = state;
    }
    first = 0;
}

/* main */

int main(void)
{
    static const uint16_t leds[4] = { GPIO_PIN_12, GPIO_PIN_13, GPIO_PIN_14, GPIO_PIN_15 };
    char msg[128], t[12], h[12];
    uint32_t t_chase = 0, t_sens = 0, t_print = 0, t_adc = 0;
    int idx = 0, dir = 1, paused = 0, prev_b1 = 0, prev_ext = 1, has_bme = 0, alarm = 0;
    int32_t t10 = 0, h10 = 0;
    uint16_t pot = 0;

    HAL_Init();
    gpio_init();
    periph_init();
    adc_init();

    print("\r\n=== Demo composants : demarrage ===\r\n");
    bme_init();
    lcd_init();
    screen_static();

    while (1) {
        uint32_t now = HAL_GetTick();

        /* Bouton bleu PA0 : un appui inverse le sens */
        int b1 = HAL_GPIO_ReadPin(GPIOA, GPIO_PIN_0) == GPIO_PIN_SET;
        if (b1 && !prev_b1) {
            dir = -dir;
            print(dir > 0 ? "B1 : sens +\r\n" : "B1 : sens -\r\n");
        }
        prev_b1 = b1;

        /* Bouton externe PB1 (actif a l'etat bas) : pause / reprise */
        int ext = HAL_GPIO_ReadPin(GPIOB, GPIO_PIN_1) == GPIO_PIN_SET;
        if (!ext && prev_ext) {
            paused = !paused;
            print(paused ? "PB1 : pause\r\n" : "PB1 : reprise\r\n");
        }
        prev_ext = ext;

        /* Potentiometre : vitesse du chenillard (50 a 500 ms) */
        if (now - t_adc >= 50) {
            t_adc = now;
            pot = adc_read();
        }
        uint32_t period = 50u + (uint32_t)pot * 450u / 4095u;

        if (!paused && now - t_chase >= period) {
            t_chase = now;
            HAL_GPIO_WritePin(GPIOD, leds[idx], GPIO_PIN_RESET);
            idx = (idx + dir + 4) % 4;
            HAL_GPIO_WritePin(GPIOD, leds[idx], GPIO_PIN_SET);
        }

        /* Capteur + ecran toutes les 250 ms */
        if (now - t_sens >= 250) {
            t_sens = now;
            has_bme = bme_measure(&t10, &h10);
            alarm = has_bme && t10 > 300;   /* alarme au-dessus de 30,0 C */
            HAL_GPIO_WritePin(GPIOB, GPIO_PIN_0, alarm ? GPIO_PIN_SET : GPIO_PIN_RESET);
            screen_update(pot, has_bme, t10, h10, alarm, paused, dir);
        }

        /* Etat sur l'UART toutes les secondes */
        if (now - t_print >= 1000) {
            t_print = now;
            fmt_x10(t, sizeof t, t10);
            fmt_x10(h, sizeof h, h10);
            snprintf(msg, sizeof msg, "POT=%u  T=%s C  H=%s %%%s%s\r\n",
                     (unsigned)pot, has_bme ? t : "--", has_bme ? h : "--",
                     alarm ? "  [ALARME]" : "", paused ? "  [PAUSE]" : "");
            print(msg);
        }

        /* Dort jusqu'a la prochaine interruption (SysTick, 1 ms) au lieu de
           tourner a vide : economise l'energie (et rend Renode bien plus rapide). */
        __WFI();
    }
}
