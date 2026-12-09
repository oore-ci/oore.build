-- The simulator or emulator a step's tests ran on, such as
-- "iPhone 16 (iOS 18.2)". NULL for steps that ran no device.
ALTER TABLE build_test_step_summaries ADD COLUMN device TEXT;
