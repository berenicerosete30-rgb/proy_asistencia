#include <WiFi.h>
#include <HTTPClient.h>
#include <SPI.h>
#include <MFRC522.h>
#include <NimBLEDevice.h>
#include <mbedtls/md.h>

// --- CONFIGURACIÓN DE RED Y SERVIDOR ---
const char* WIFI_SSID     = "TU_WIFI";
const char* WIFI_PASS     = "TU_PASSWORD";
const char* SERVER_URL    = "http://192.168.1.100:3000"; // IP de tu servidor Node.js
const char* DEVICE_KEY    = "3003";
const char* SHARED_SECRET = "secreto_papeleria_trenecito_2026";

// --- PINES (NodeMCU ESP-32S V1.1) ---
#define SS_PIN    5
#define RST_PIN   22
#define LED_VERDE 4
#define LED_AZUL  2
#define BUZZER    16

// --- UUIDs BLE ---
#define SERVICE_UUID        "4fafc201-1fb5-459e-8fcc-c5c9c331914b"
#define CHAR_TOKEN_UUID     "beb5483e-36e1-4688-b7f5-ea07361b26a8"
#define CHAR_ACK_UUID       "1c95d5e3-d8f7-413a-bf3d-7a2e5d7be87e"

MFRC522 rfid(SS_PIN, RST_PIN);
NimBLECharacteristic* pTokenChar = nullptr;
NimBLECharacteristic* pAckChar   = nullptr;

unsigned long ultimoTokenMs = 0;
String tokenActual = "";

String generarTokenDinamico(unsigned long ventanaTiempo) {
  String msg = String(ventanaTiempo);
  byte hmacResult[32];
  mbedtls_md_context_t ctx;
  mbedtls_md_init(&ctx);
  mbedtls_md_setup(&ctx, mbedtls_md_info_from_type(MBEDTLS_MD_SHA256), 1);
  mbedtls_md_hmac_starts(&ctx, (const unsigned char*)SHARED_SECRET, strlen(SHARED_SECRET));
  mbedtls_md_hmac_update(&ctx, (const unsigned char*)msg.c_str(), msg.length());
  mbedtls_md_hmac_finish(&ctx, hmacResult);
  mbedtls_md_free(&ctx);

  uint32_t code = ((hmacResult[0] & 0x7F) << 24) | (hmacResult[1] << 16) | (hmacResult[2] << 8) | hmacResult[3];
  char buf[7];
  snprintf(buf, sizeof(buf), "%06u", code % 1000000);
  return String(buf);
}

void activarConfirmacion() {
  digitalWrite(LED_VERDE, HIGH);
  tone(BUZZER, 1200, 180);
  delay(200);
  tone(BUZZER, 1600, 220);
  delay(1800);
  digitalWrite(LED_VERDE, LOW);
}

class AckCallbacks : public NimBLECharacteristicCallbacks {
  void onWrite(NimBLECharacteristic* pChar) override {
    if (pChar->getValue() == "OK") activarConfirmacion();
  }
};

void setup() {
  Serial.begin(115200);
  pinMode(LED_VERDE, OUTPUT);
  pinMode(LED_AZUL, OUTPUT);
  pinMode(BUZZER, OUTPUT);

  SPI.begin(18, 19, 23, 5);
  rfid.PCD_Init();

  WiFi.begin(WIFI_SSID, WIFI_PASS);
  while (WiFi.status() != WL_CONNECTED) {
    delay(300);
    digitalWrite(LED_AZUL, !digitalRead(LED_AZUL));
  }
  digitalWrite(LED_AZUL, HIGH);
  configTime(-6 * 3600, 0, "pool.ntp.org");

  NimBLEDevice::init("ElTrenecito-ESP32");
  NimBLEServer* pServer = NimBLEDevice::createServer();
  NimBLEService* pService = pServer->createService(SERVICE_UUID);

  pTokenChar = pService->createCharacteristic(CHAR_TOKEN_UUID, NIMBLE_PROPERTY::READ | NIMBLE_PROPERTY::NOTIFY);
  pAckChar   = pService->createCharacteristic(CHAR_ACK_UUID, NIMBLE_PROPERTY::WRITE);
  pAckChar->setCallbacks(new AckCallbacks());

  pService->start();
  NimBLEAdvertising* pAdvertising = NimBLEDevice::getAdvertising();
  pAdvertising->addServiceUUID(SERVICE_UUID);
  pAdvertising->start();
}

void loop() {
  if (millis() - ultimoTokenMs > 5000) {
    ultimoTokenMs = millis();
    time_t now = time(nullptr);
    if (now > 100000) {
      String nuevo = generarTokenDinamico(now / 30);
      if (nuevo != tokenActual) {
        tokenActual = nuevo;
        pTokenChar->setValue(tokenActual.c_str());
        pTokenChar->notify();
      }
    }
  }

  if (rfid.PICC_IsNewCardPresent() && rfid.PICC_ReadCardSerial()) {
    String uid = "";
    for (byte i = 0; i < rfid.uid.size; i++) {
      uid += String(rfid.uid.uidByte[i] < 0x10 ? "0" : "") + String(rfid.uid.uidByte[i], HEX);
    }
    uid.toUpperCase();

    if (WiFi.status() == WL_CONNECTED) {
      HTTPClient http;
      http.begin(String(SERVER_URL) + "/api/punch");
      http.addHeader("Content-Type", "application/json");
      http.addHeader("x-api-key", DEVICE_KEY);
      http.POST("{\"uid\":\"" + uid + "\"}");
      http.end();
    }
    activarConfirmacion();
    rfid.PICC_HaltA();
    rfid.PCD_StopCrypto1();
  }
}
