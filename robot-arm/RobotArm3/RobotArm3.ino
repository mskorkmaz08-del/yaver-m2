/*
  ROBOT ARM 3  -  a stepper base, two servos, a joystick and a knob
  ------------------------------------------------------------------
  Stepper (28BYJ-48 + ULN2003 board) = the base: turns the whole arm around.
  Servo 1 = the shoulder: lifts the arm up and down.
  Servo 2 = the elbow (or a gripper): bends the end of the arm (or opens/closes).

  Controls:
    joystick left / right = turn the base (the further you push, the faster)
    joystick up / down    = lift / lower the shoulder
    the knob (10K pot)    = the elbow / gripper: it follows the knob's position

  Joystick button (press down on the stick):
    press          = remember this position (up to 20)
    hold 1 second  = play the remembered positions back, over and over
                     (press again, or move a control, to stop)
    hold 3 seconds = forget all positions and go back to the start

  Wiring:
    ULN2003 board  IN1 -> D8, IN2 -> D9, IN3 -> D10, IN4 -> D11, + -> 5V, - -> GND
                   (the stepper's white plug goes into the board)
    Servo 1        orange -> D5, red -> 5V, brown -> GND
    Servo 2        orange -> D6, red -> 5V, brown -> GND
    Joystick       VRx -> A0, VRy -> A1, SW -> D2, +5V -> 5V, GND -> GND
    Knob (pot)     outer legs -> 5V and GND, middle leg -> A2

  Power: the stepper and two servos together need more than the Uno's USB
  port gives. Power the ULN2003 board's + and both servos' red wires from
  4 AA batteries or a 5V power module, and connect that supply's minus to
  the Uno's GND. Otherwise the Uno may restart or the servos shake.

  The base starts at "0" wherever it is when you switch on, and can turn
  half a turn each way from there (so the wires don't wind up).
*/

#include <Servo.h>

const uint8_t STEP_PINS[4] = {8, 9, 10, 11};  // ULN2003 IN1..IN4
const uint8_t PIN_SHOULDER = 5;
const uint8_t PIN_ELBOW = 6;
const uint8_t PIN_X = A0;
const uint8_t PIN_Y = A1;
const uint8_t PIN_KNOB = A2;
const uint8_t PIN_BUTTON = 2;

// Limits: adjust to your build. The Serial Monitor (115200) shows where it is.
const long BASE_LIMIT = 2048;        // half-steps each way from the start (4096 = one full turn)
const int SHOULDER_MIN = 20, SHOULDER_MAX = 160;
const int ELBOW_MIN = 10, ELBOW_MAX = 170;

const int DEAD_ZONE = 60;            // joystick wobble around the middle that is ignored
const float SHOULDER_SPEED = 2.5;    // degrees per 15 ms at full push
const uint16_t FASTEST_STEP_US = 1100;  // the stepper's top speed (smaller skips steps)
const bool INVERT_X = false;         // true if the base turns the wrong way
const bool INVERT_Y = true;          // true if up/down is the wrong way round

Servo shoulder, elbow;
float shoulderAngle = 90, elbowAngle = 90;
long basePos = 0;                    // where the base is, in half-steps from the start
uint8_t phase = 0;
uint32_t lastStepUs = 0, lastMoveMs = 0;
bool coilsOn = false;

// --- the stepper, one half-step at a time (never waits, so everything moves together)
const uint8_t HALF_STEPS[8] = {0b1000, 0b1100, 0b0100, 0b0110, 0b0010, 0b0011, 0b0001, 0b1001};
void coils(uint8_t pattern) {
  for (uint8_t i = 0; i < 4; i++) digitalWrite(STEP_PINS[i], (pattern >> (3 - i)) & 1);
  coilsOn = pattern != 0;
}
void stepBase(int8_t dir) {
  phase = (phase + (dir > 0 ? 1 : 7)) & 7;
  coils(HALF_STEPS[phase]);
  basePos += dir;
  lastMoveMs = millis();
}
// Turn toward `target` at one half-step per `us` microseconds. True when there.
bool baseToward(long target, uint16_t us) {
  if (basePos == target) return true;
  if (micros() - lastStepUs >= us) { lastStepUs = micros(); stepBase(target > basePos ? 1 : -1); }
  return false;
}

// How far the stick is pushed, -1 to 1, with the wobbly middle ignored.
float stick(uint8_t pin, bool invert) {
  int v = analogRead(pin) - 512;
  if (abs(v) < DEAD_ZONE) return 0;
  float f = (v > 0 ? v - DEAD_ZONE : v + DEAD_ZONE) / float(512 - DEAD_ZONE);
  f = constrain(f, -1.0, 1.0);
  return invert ? -f : f;
}
int knobAngle() { return map(analogRead(PIN_KNOB), 0, 1023, ELBOW_MIN, ELBOW_MAX); }

bool stepToward(float& angle, float target, float speed) {
  float d = target - angle;
  if (abs(d) <= speed) { angle = target; return true; }
  angle += d > 0 ? speed : -speed;
  return false;
}

// --- remembered positions
const uint8_t MAX_POSES = 20;
long poseBase[MAX_POSES];
uint8_t poseShoulder[MAX_POSES], poseElbow[MAX_POSES];
uint8_t poseCount = 0, playIndex = 0;
bool playing = false, homing = false;
int knobWhenPlayStarted = 0;

void startPlaying() {
  playing = true; playIndex = 0; knobWhenPlayStarted = analogRead(PIN_KNOB);
}

bool btnDown = false, holdDone = false, longDone = false;
uint32_t btnSince = 0, btnChange = 0;
void pollButton(uint32_t now) {
  bool down = digitalRead(PIN_BUTTON) == LOW;
  if (down != btnDown && now - btnChange > 30) {
    btnChange = now;
    btnDown = down;
    if (down) { btnSince = now; holdDone = longDone = false; }
    else if (!holdDone) {                       // a short press
      if (playing || homing) { playing = homing = false; Serial.println(F("Stopped.")); }
      else if (poseCount < MAX_POSES) {
        poseBase[poseCount] = basePos;
        poseShoulder[poseCount] = shoulderAngle;
        poseElbow[poseCount] = elbowAngle;
        poseCount++;
        Serial.print(F("Remembered position ")); Serial.println(poseCount);
      } else Serial.println(F("Memory full (20). Hold 3 s to clear."));
    }
  }
  if (btnDown && !holdDone && now - btnSince >= 1000) {
    holdDone = true;
    if (poseCount) { startPlaying(); Serial.println(F("Playing back...")); }
    else Serial.println(F("Nothing remembered yet: press to remember a position."));
  }
  if (btnDown && !longDone && now - btnSince >= 3000) {
    longDone = true;
    playing = false; homing = true; poseCount = 0;
    Serial.println(F("Forgot everything. Going back to the start."));
  }
}

void setup() {
  Serial.begin(115200);
  for (uint8_t i = 0; i < 4; i++) pinMode(STEP_PINS[i], OUTPUT);
  pinMode(PIN_BUTTON, INPUT_PULLUP);
  elbowAngle = knobAngle();
  shoulder.attach(PIN_SHOULDER);
  elbow.attach(PIN_ELBOW);
  shoulder.write(shoulderAngle);
  elbow.write(elbowAngle);
  Serial.println(F("Robot arm ready: joystick for the base and shoulder, the knob for the elbow."));
}

uint32_t lastServoMs = 0, lastPrint = 0, arrivedAt = 0;
void loop() {
  uint32_t now = millis();
  pollButton(now);
  float x = stick(PIN_X, INVERT_X), y = stick(PIN_Y, INVERT_Y);

  // Moving a control while it plays back takes over again.
  if ((playing || homing) && (x || y || abs(analogRead(PIN_KNOB) - knobWhenPlayStarted) > 40) && !(homing && !x && !y)) {
    playing = homing = false;
    Serial.println(F("You took over."));
  }

  // The base (checked every pass: the stepper needs its steps on time)
  if (playing) {
    bool baseThere = baseToward(poseBase[playIndex], FASTEST_STEP_US + 300);
    if (now - lastServoMs >= 15) {
      lastServoMs = now;
      bool there = baseThere & stepToward(shoulderAngle, poseShoulder[playIndex], 1.5) & stepToward(elbowAngle, poseElbow[playIndex], 1.5);
      if (!there) arrivedAt = 0;
      else if (!arrivedAt) arrivedAt = now;
      else if (now - arrivedAt > 400) { playIndex = (playIndex + 1) % poseCount; arrivedAt = 0; }
    }
  } else if (homing) {
    bool baseThere = baseToward(0, FASTEST_STEP_US + 300);
    if (now - lastServoMs >= 15) {
      lastServoMs = now;
      if (baseThere & stepToward(shoulderAngle, 90, 1.5)) { homing = false; Serial.println(F("At the start.")); }
      elbowAngle = knobAngle();
    }
  } else {
    if (x) {
      int8_t dir = x > 0 ? 1 : -1;
      uint32_t us = FASTEST_STEP_US / abs(x);              // less push = slower
      if (us > 20000) us = 20000;
      bool inside = dir > 0 ? basePos < BASE_LIMIT : basePos > -BASE_LIMIT;
      if (inside && micros() - lastStepUs >= us) { lastStepUs = micros(); stepBase(dir); }
    }
    if (now - lastServoMs >= 15) {
      lastServoMs = now;
      shoulderAngle = constrain(shoulderAngle + y * SHOULDER_SPEED, SHOULDER_MIN, SHOULDER_MAX);
      stepToward(elbowAngle, knobAngle(), 3);              // follows the knob, smoothly
    }
  }
  shoulder.write(round(shoulderAngle));
  elbow.write(round(elbowAngle));

  // Let the stepper's coils rest when the base hasn't moved for a second (they get warm).
  if (coilsOn && now - lastMoveMs > 1000) coils(0);

  if (now - lastPrint > 300) {
    lastPrint = now;
    Serial.print(F("base ")); Serial.print(basePos * 360L / 4096); Serial.print(F(" deg"));
    Serial.print(F("  shoulder ")); Serial.print(round(shoulderAngle));
    Serial.print(F("  elbow ")); Serial.println(round(elbowAngle));
  }
}
