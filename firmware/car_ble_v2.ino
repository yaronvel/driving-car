#include <Arduino.h>
#include <BLE.h>
#include <cstdlib>
#include <cstring>

const BLEUUID serviceId("c45a1000-65cc-46ed-a550-a30373a92e46");
const BLEUUID commandId("c45a1001-65cc-46ed-a550-a30373a92e46");

const int leftA = 16, leftB = 17, rightA = 26, rightB = 5;
const bool invertLeft = false, invertRight = false;
const int baseDuty = 190;
const float turnRatio = 0.45f; // inner wheel speed factor during blended arc motion
const uint32_t leaseMs = 550;

portMUX_TYPE lock = portMUX_INITIALIZER_UNLOCKED;
char requested = 'S', applied = 'S';
int requestedTurn = 0, appliedTurn = 0; // -100 (full left) .. 0 (straight) .. +100 (full right)
uint32_t lastWrite = 0;

void requestMotion(char command, int turnVal) {
  if (turnVal < -100) turnVal = -100;
  if (turnVal > 100) turnVal = 100;
  portENTER_CRITICAL(&lock);
  requested = command;
  requestedTurn = turnVal;
  lastWrite = millis();
  portEXIT_CRITICAL(&lock);
}

void writeMotorChannel(int a, int b, int signedSpeed, bool inverted) {
  if (inverted) signedSpeed = -signedSpeed;
  if (signedSpeed > 255) signedSpeed = 255;
  if (signedSpeed < -255) signedSpeed = -255;

  if (signedSpeed > 0) {
    analogWrite(a, signedSpeed);
    analogWrite(b, 0);
  } else if (signedSpeed < 0) {
    analogWrite(a, 0);
    analogWrite(b, -signedSpeed);
  } else {
    analogWrite(a, 0);
    analogWrite(b, 0);
  }
}

void applyDrive(char cmd, int turnVal) {
  int leftSpeed = 0;
  int rightSpeed = 0;

  float t = abs(turnVal) / 100.0f;
  float innerFactor = 1.0f - (1.0f - turnRatio) * t;

  switch (cmd) {
    case 'F':
      leftSpeed = baseDuty;
      rightSpeed = baseDuty;
      if (turnVal > 0) {
        rightSpeed = int(baseDuty * innerFactor);
      } else if (turnVal < 0) {
        leftSpeed = int(baseDuty * innerFactor);
      }
      break;

    case 'B':
      leftSpeed = -baseDuty;
      rightSpeed = -baseDuty;
      if (turnVal > 0) {
        rightSpeed = -int(baseDuty * innerFactor);
      } else if (turnVal < 0) {
        leftSpeed = -int(baseDuty * innerFactor);
      }
      break;

    case 'R':
      leftSpeed = baseDuty;
      rightSpeed = -baseDuty;
      break;

    case 'L':
      leftSpeed = -baseDuty;
      rightSpeed = baseDuty;
      break;

    case 'S':
    default:
      leftSpeed = 0;
      rightSpeed = 0;
      break;
  }

  writeMotorChannel(leftA, leftB, leftSpeed, invertLeft);
  writeMotorChannel(rightA, rightB, rightSpeed, invertRight);
}

void parseBlePayload(const uint8_t *data, size_t length) {
  if (!data || length == 0) {
    requestMotion('S', 0);
    return;
  }

  char buf[24];
  size_t copyLen = length < sizeof(buf) - 1 ? length : sizeof(buf) - 1;
  memcpy(buf, data, copyLen);
  buf[copyLen] = '\0';

  char cmd = buf[0];
  if (!strchr("FBLRS", cmd)) {
    requestMotion('S', 0);
    return;
  }

  int turnVal = 0;
  if (cmd == 'L') {
    turnVal = -100;
  } else if (cmd == 'R') {
    turnVal = 100;
  }

  const char *colon = strchr(buf, ':');
  if (colon != nullptr) {
    turnVal = atoi(colon + 1);
  }

  requestMotion(cmd, turnVal);
}

void setup() {
  for (int pin : {leftA, leftB, rightA, rightB}) {
    pinMode(pin, OUTPUT);
    digitalWrite(pin, LOW);
  }
  Serial.begin(115200);
  BLE.begin("Yaron-BLE");
  BLEServer server = BLE.createServer();
  BLEService svc = server.createService(serviceId);
  // Allow both write types so Android (often without-response) and iPhone
  // (stricter, with-response) can control the car.
  BLECharacteristic cmd = svc.createCharacteristic(
      commandId,
      BLEProperty::Write | BLEProperty::WriteWithoutResponse,
      BLEPermission::WriteOpen);
  cmd.onWrite([](BLECharacteristic &ch, const BLEConnInfo &) {
    size_t length = 0;
    const uint8_t *data = ch.getValue(&length);
    parseBlePayload(data, length);
  });
  server.onDisconnect([](BLEServer &, const BLEConnInfo &, uint8_t) {
    requestMotion('S', 0);
  });
  server.advertiseOnDisconnect(true);
  server.start();
  auto adv = server.getAdvertising();
  adv.addServiceUUID(serviceId);
  adv.setScanResponse(true);
  adv.setName("Yaron-BLE");
  server.startAdvertising();
}

void loop() {
  portENTER_CRITICAL(&lock);
  if (millis() - lastWrite >= leaseMs) {
    requested = 'S';
    requestedTurn = 0;
  }
  char nextCmd = requested;
  int nextTurn = requestedTurn;
  portEXIT_CRITICAL(&lock);

  if (nextCmd != applied || nextTurn != appliedTurn) {
    applyDrive(nextCmd, nextTurn);
    applied = nextCmd;
    appliedTurn = nextTurn;
    Serial.printf("Output: %c (turn=%d)\n", nextCmd, nextTurn);
  }
  delay(5);
}
