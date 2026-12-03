#!/usr/bin/env bash
set -euo pipefail

project=mobile/ios/App/App.xcodeproj
device=$(xcrun simctl list devices available -j | python3 -c '
import json, sys
devices = json.load(sys.stdin)["devices"]
for runtime in sorted(devices, reverse=True):
    if ".iOS-" not in runtime:
        continue
    for device in devices[runtime]:
        if device["name"].startswith("iPhone"):
            print(device["udid"])
            sys.exit(0)
sys.exit("No available iPhone simulator")
')
xcrun simctl boot "$device"
xcodebuild -project "$project" -scheme App -configuration Release \
  -destination "platform=iOS Simulator,id=$device" -derivedDataPath "$RUNNER_TEMP/ios-build" \
  CODE_SIGNING_ALLOWED=NO build -quiet
app="$RUNNER_TEMP/ios-build/Build/Products/Release-iphonesimulator/App.app"
test -s "$app/public/index.html"
xcrun simctl bootstatus "$device" -b
xcrun simctl install "$device" "$app"
xcrun simctl launch "$device" vn.ihome.crm
xcrun swiftc mobile/check-login-screen.swift -o "$RUNNER_TEMP/check-login-screen"
for attempt in {1..15}; do
  xcrun simctl io "$device" screenshot "$RUNNER_TEMP/ios-login.png"
  if "$RUNNER_TEMP/check-login-screen" "$RUNNER_TEMP/ios-login.png"; then exit 0; fi
  sleep 3
done
echo 'CRM did not show its login form on the iPhone simulator.' >&2
exit 1
