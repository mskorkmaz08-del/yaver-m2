/*
  ROBOT ARM  -  two servos and a joystick
  ---------------------------------------
  Servo 1 (the base) turns the arm left and right.
  Servo 2 (the shoulder), sitting on the base servo's horn, lifts it up and down.

  Joystick:
    left / right  = turn the base
    up / down     = lift / lower the arm
    The further you push, the faster it moves; let go and it stays there.

  Joystick button (press down on the stick):
    press          = remember this position (up to 20)
    hold 1 second  = play the remembered positions back, over and over
                     (press again to stop)
    hold 3 seconds = forget all positions and go to the middle

  Wiring:
    Servo 1 (base)      orange -> D9,  red -> 5V, brown -> GND
    Servo 2 (shoulder)  orange -> D10, red -> 5V, brown -> GND
    Joystick            VRx -> A0, VRy -> A1, SW -> D2, +5V -> 5V, GND -> GND

  Power: two servos moving at once can pull more than the Uno's USB port
  gives, and the Uno restarts or the servos shake. If that happens, power the
  servos' red wires from 4 AA batteries (or a 5V power module) instead, and
  connect that supply's minus to the Uno's GND.
*/

#include <Servo.h>

const uint8_t PIN_BASE = 9;
const uint8_t PIN_SHOULDER = 10;
const uint8_t PIN_X = A0;
const uint8_t PIN_Y = A1;
const uint8_t PIN_BUTTON = 2;

// Limits, so the arm doesn't push against itself or the table. Adjust them
// to your build: watch the Serial Monitor while you move to find your numbers.
const int BASE_MIN = 0, BASE_MAX = 180;
const int SHOULDER_MIN = 20, SHOULDER_MAX = 160;

const int DEAD_ZONE = 60;          // joystick wobble around the middle that is ignored
const float MAX_SPEED = 2.5;       // degrees per step at full push (a step is 15 ms)
const bool INVERT_X = false;       // true if the base turns the wrong way
const bool INVERT_Y = true;        // true if up/down is the wrong way round

Servo base, shoulder;
float baseAngle = 90, shoulderAngle = 90;

const uint8_t MAX_POSES = 20;
uint8_t poseBase[MAX_POSES], poseShoulder[MAX_POSES];
uint8_t poseCount = 0;
bool playing = false;
uint8_t playIndex = 0;

void setup() {
  Serial.begin(115200);
  pinMode(PIN_BUTTON, INPUT_PULLUP);
  base.attach(PIN_BASE);
  shoulder.attach(PIN_SHOULDER);
  base.write(baseAngle);
  shoulder.write(shoulderAngle);
  Serial.println(F("Robot arm ready. Move the joystick."));
}

// How far the stick is pushed, -1 to 1, with the wobbly middle ignored.
float stick(uint8_t pin, bool invert) {
  int v = analogRead(pin) - 512;
  if (abs(v) < DEAD_ZONE) return 0;
  float f = (v > 0 ? v - DEAD_ZONE : v + DEAD_ZONE) / float(512 - DEAD_ZONE);
  f = constrain(f, -1.0, 1.0);
  return invert ? -f : f;
}

// Moves one step toward a target, at most `speed` degrees. True when there.
bool stepToward(float& angle, float target, float speed) {
  float d = target - angle;
  if (abs(d) <= speed) { angle = target; return true; }
  angle += d > 0 ? speed : -speed;
  return false;
}

// The button: a short press, a 1 s hold and a 3 s hold do different things.
bool btnDown = false, holdDone = false, longDone = false;
uint32_t btnSince = 0, btnChange = 0;
void pollButton(uint32_t now) {
  bool down = digitalRead(PIN_BUTTON) == LOW;
  if (down != btnDown && now - btnChange > 30) {
    btnChange = now;
    btnDown = down;
    if (down) { btnSince = now; holdDone = longDone = false; }
    else if (!holdDone) {                         // a short press
      if (playing) { playing = false; Serial.println(F("Stopped.")); }
      else if (poseCount < MAX_POSES) {
        poseBase[poseCount] = baseAngle;
        poseShoulder[poseCount] = shoulderAngle;
        poseCount++;
        Serial.print(F("Remembered position ")); Serial.println(poseCount);
      } else Serial.println(F("Memory full (20). Hold 3 s to clear."));
    }
  }
  if (btnDown && !holdDone && now - btnSince >= 1000) {
    holdDone = true;
    if (poseCount) { playing = true; playIndex = 0; Serial.println(F("Playing back...")); }
    else Serial.println(F("Nothing remembered yet: press to remember a position."));
  }
  if (btnDown && !longDone && now - btnSince >= 3000) {
    longDone = true;
    playing = false;
    poseCount = 0;
    Serial.println(F("Forgot everything. Back to the middle."));
    while (!(stepToward(baseAngle, 90, 1.5) & stepToward(shoulderAngle, 90, 1.5))) {
      base.write(round(baseAngle)); shoulder.write(round(shoulderAngle)); delay(15);
    }
  }
}

uint32_t lastStep = 0, lastPrint = 0;
void loop() {
  uint32_t now = millis();
  pollButton(now);
  if (now - lastStep < 15) return;
  lastStep = now;

  if (playing) {
    // Glide to the next remembered position, pause briefly, then the next one.
    static uint32_t arrivedAt = 0;
    bool there = stepToward(baseAngle, poseBase[playIndex], 1.5) & stepToward(shoulderAngle, poseShoulder[playIndex], 1.5);
    if (!there) arrivedAt = 0;
    else if (!arrivedAt) arrivedAt = now;
    else if (now - arrivedAt > 400) { playIndex = (playIndex + 1) % poseCount; arrivedAt = 0; }
    // Touching the joystick takes over again.
    if (stick(PIN_X, INVERT_X) || stick(PIN_Y, INVERT_Y)) { playing = false; Serial.println(F("Joystick took over.")); }
  } else {
    baseAngle = constrain(baseAngle + stick(PIN_X, INVERT_X) * MAX_SPEED, BASE_MIN, BASE_MAX);
    shoulderAngle = constrain(shoulderAngle + stick(PIN_Y, INVERT_Y) * MAX_SPEED, SHOULDER_MIN, SHOULDER_MAX);
  }
  base.write(round(baseAngle));
  shoulder.write(round(shoulderAngle));

  if (now - lastPrint > 300) {                    // where it is, for finding your limits
    lastPrint = now;
    Serial.print(F("base ")); Serial.print(round(baseAngle));
    Serial.print(F("  shoulder ")); Serial.println(round(shoulderAngle));
  }
}
