# Robot arm: 3 joints from the kit

A stepper turns the base, servo 1 lifts the shoulder, servo 2 bends the elbow (or works a gripper). The joystick drives the base and shoulder, the 10K knob the elbow; pressing the joystick remembers positions and holding it plays them back.

- **3D build, step by step, every wire labelled:** https://mskorkmaz08-del.github.io/yaver-m2/#academy/robot-arm
- **Sketch:** `RobotArm3/RobotArm3.ino` (the simpler two-servo version without the stepper and knob: `RobotArm/RobotArm.ino`)

| From | To |
|---|---|
| ULN2003 IN1 / IN2 / IN3 / IN4 | D8 / D9 / D10 / D11 |
| ULN2003 + / − | + rail / − rail |
| Servo 1 (shoulder) orange / red / brown | D5 / + rail / − rail |
| Servo 2 (elbow) orange / red / brown | D6 / + rail / − rail |
| Joystick VRx / VRy / SW | A0 / A1 / D2 |
| Joystick +5V / GND | + rail / − rail |
| Knob outer legs / middle leg | + and − rails / A2 |
| Uno 5V / GND | + rail / − rail |

The stepper and two servos together need more than USB gives: if the Uno restarts or the servos shake, power the + rail from 4 AA batteries or a 5V module and connect its − to the Uno's GND.
