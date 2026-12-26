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
test -s "$app/public/free/index.html"
test -s "$app/Settings.bundle/Root.plist"
xcrun simctl bootstatus "$device" -b
xcrun simctl install "$device" "$app"
xcrun swiftc mobile/check-login-screen.swift -o "$RUNNER_TEMP/check-login-screen"
projects=(default free)
default_project=free
if [[ -s "$app/public/greenx/index.html" ]]; then
  projects+=(greenx)
  default_project=greenx
fi
for project in "${projects[@]}"; do
  expected="$project"
  if [[ "$project" == default ]]; then
    xcrun simctl launch "$device" vn.ihome.crm
    expected="$default_project"
  else
    xcrun simctl launch "$device" vn.ihome.crm -CrmTestProject "$project"
  fi
  screenshot="$RUNNER_TEMP/ios-login-$project.png"
  for attempt in {1..15}; do
    xcrun simctl io "$device" screenshot "$screenshot"
    if "$RUNNER_TEMP/check-login-screen" "$screenshot" "$expected"; then break; fi
    sleep 3
  done
  "$RUNNER_TEMP/check-login-screen" "$screenshot" "$expected" || { echo "Missing login form for $project" >&2; exit 1; }
  xcrun simctl terminate "$device" vn.ihome.crm
done
