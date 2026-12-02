#include <Arduino.h>

/*
 * ============================================================================
 *  SEGUIDOR DE LÍNEA VELOCISTA - ESP32 + L293D + QTR-8A (8 SENSORES)
 *  Configuración: LÍNEA BLANCA SOBRE FONDO NEGRO (Umbral Fijo)
 * ============================================================================
 */

// ======================== ASIGNACIÓN DE PINES ===============================
// Sensores QTR analógicos (de izquierda a derecha: S0 a S7)
const uint8_t PINES_SENSORES[8] = {32, 33, 34, 35, 25, 26, 27, 14};
#define IR_PIN 13  // Encendido de LEDs emisores IR

// Motor Izquierdo (L293D Canal A)
#define ENA 12
#define IN1 15
#define IN2 2

// Motor Derecho (L293D Canal B)
#define ENB 4
#define IN3 16
#define IN4 17

// ======================= CONFIGURACIÓN DE PISTA =============================
// En sensores reflectivos (como Pololu QTR o módulos TCRT5000):
// - La superficie BLANCA refleja mucha luz (lectura analógica baja o alta según módulo).
// Si tu módulo entrega valores MENORES a UMBRAL sobre blanco: deja ES_LINEA_MENOR_QUE_UMBRAL = true.
// Si tu módulo entrega valores MAYORES sobre blanco: cámbialo a false.
const bool ES_LINEA_MENOR_QUE_UMBRAL = true; 
const int UMBRAL_DETECCION = 1800; // Rango ADC ESP32: 0 - 4095

// ======================= PARÁMETROS DE VELOCIDAD ============================
const int VELOCIDAD_BASE   = 90;   // Velocidad crucero en línea recta (0 a 255)
const int VELOCIDAD_MAX    = 150;  // Límite máximo para cada motor
const int VELOCIDAD_MIN    = -60;  // Permite contra-rotación suave en curvas fuertes

// ========================= PARÁMETROS CONTROL PID ===========================
// Ajusta según la pista y el chasis
float Kp = 0.045;   // Reacción proporcional al desvío
float Ki = 0.0000;  // Integral (normalmente 0 en seguidores rápidos)
float Kd = 0.350;   // Reacción amortiguadora a cambios bruscos

// Variables internas del control
int error = 0;
int errorAnterior = 0;
float integral = 0;
int ultimaPosicion = 3500; // Centro virtual (entre sensor 0 [0] y sensor 7 [7000])

// Array de lecturas en crudo
int lecturas[8];

// ===================== CONTROL MOTORES (L293D) ==============================
void moverMotores(int velocidadIzq, int velocidadDer) {
  // Limitar al rango permitido
  velocidadIzq = constrain(velocidadIzq, VELOCIDAD_MIN, VELOCIDAD_MAX);
  velocidadDer = constrain(velocidadDer, VELOCIDAD_MIN, VELOCIDAD_MAX);

  // Motor Izquierdo
  if (velocidadIzq >= 0) {
    digitalWrite(IN1, HIGH);
    digitalWrite(IN2, LOW);
    analogWrite(ENA, velocidadIzq);
  } else {
    digitalWrite(IN1, LOW);
    digitalWrite(IN2, HIGH);
    analogWrite(ENA, abs(velocidadIzq));
  }

  // Motor Derecho
  if (velocidadDer >= 0) {
    digitalWrite(IN3, HIGH);
    digitalWrite(IN4, LOW);
    analogWrite(ENB, velocidadDer);
  } else {
    digitalWrite(IN3, LOW);
    digitalWrite(IN4, HIGH);
    analogWrite(ENB, abs(velocidadDer));
  }
}

// ===================== LECTURA Y CÁLCULO DE POSICIÓN ========================
// Retorna la posición ponderada de 0 a 7000 (3500 = centrado)
// Si no detecta línea, devuelve -1
int calcularPosicionLinea() {
  long sumaPonderada = 0;
  int sensoresSobreLinea = 0;

  for (int i = 0; i < 8; i++) {
    lecturas[i] = analogRead(PINES_SENSORES[i]);

    bool sobreLinea;
    if (ES_LINEA_MENOR_QUE_UMBRAL) {
      sobreLinea = (lecturas[i] < UMBRAL_DETECCION);
    } else {
      sobreLinea = (lecturas[i] > UMBRAL_DETECCION);
    }

    if (sobreLinea) {
      sumaPonderada += (long)i * 1000;
      sensoresSobreLinea++;
    }
  }

  if (sensoresSobreLinea > 0) {
    return (int)(sumaPonderada / sensoresSobreLinea);
  }

  return -1; // Línea no encontrada
}

// =============================== SETUP ======================================
void setup() {
  Serial.begin(115200);

  // Pines de motores
  pinMode(ENA, OUTPUT);
  pinMode(IN1, OUTPUT);
  pinMode(IN2, OUTPUT);
  pinMode(ENB, OUTPUT);
  pinMode(IN3, OUTPUT);
  pinMode(IN4, OUTPUT);

  // Pin activación LED IR
  pinMode(IR_PIN, OUTPUT);
  digitalWrite(IR_PIN, HIGH); // Encender emisores

  // Pines sensores
  for (int i = 0; i < 8; i++) {
    pinMode(PINES_SENSORES[i], INPUT);
  }

  moverMotores(0, 0);
  Serial.println(">>> Seguidor de línea iniciado (Línea Blanca) <<<");
  delay(1500); // Pausa de seguridad antes de arrancar
}

// ============================ BUCLE PRINCIPAL ===============================
void loop() {
  int posicion = calcularPosicionLinea();

  // Si sale completamente de la línea, recuerda hacia dónde iba y pivota
  if (posicion == -1) {
    if (ultimaPosicion < 3500) {
      // Salió por la izquierda -> girar fuerte a la izquierda
      moverMotores(-VELOCIDAD_BASE, VELOCIDAD_BASE);
    } else {
      // Salió por la derecha -> girar fuerte a la derecha
      moverMotores(VELOCIDAD_BASE, -VELOCIDAD_BASE);
    }
    return;
  }

  ultimaPosicion = posicion;

  // Error respecto al centro (3500)
  error = posicion - 3500;

  // Cálculo PID
  integral += error;
  integral = constrain(integral, -10000, 10000);
  float derivada = error - errorAnterior;

  float correccion = (Kp * error) + (Ki * integral) + (Kd * derivada);
  errorAnterior = error;

  // Aplicación diferencial
  int motorIzq = VELOCIDAD_BASE + (int)correccion;
  int motorDer = VELOCIDAD_BASE - (int)correccion;

  moverMotores(motorIzq, motorDer);

  // Telemetría por consola cada 150 ms
  static unsigned long tUltimoPrint = 0;
  if (millis() - tUltimoPrint > 150) {
    tUltimoPrint = millis();
    Serial.printf("Pos: %4d | Err: %5d | L: %3d | R: %3d | S: ", posicion, error, motorIzq, motorDer);
    for (int i = 0; i < 8; i++) {
      Serial.printf("%4d ", lecturas[i]);
    }
    Serial.println();
  }
}