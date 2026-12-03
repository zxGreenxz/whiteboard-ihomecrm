#!/usr/bin/env bash
set -euo pipefail
umask 077
: "${IOS_DISTRIBUTION_P12_BASE64:?Missing Apple Distribution certificate}"
: "${IOS_P12_PASSWORD:?Missing P12 password}"
: "${IOS_PROFILE_BASE64:?Missing App Store Connect provisioning profile}"
: "${ASC_PRIVATE_KEY_BASE64:?Missing App Store Connect API key}"
: "${ASC_KEY_ID:?Missing Key ID}" "${ASC_ISSUER_ID:?Missing Issuer ID}"
[[ "$ASC_KEY_ID" =~ ^[A-Z0-9]{10}$ && "$ASC_ISSUER_ID" =~ ^[[:xdigit:]-]{36}$ ]]

sign_dir=$(mktemp -d "$RUNNER_TEMP/crm-sign.XXXXXX")
keychain="$sign_dir/distribution.keychain-db"
keychain_password=$(openssl rand -hex 32)
trap 'security delete-keychain "$keychain" >/dev/null 2>&1 || true' EXIT
printf '%s' "$IOS_DISTRIBUTION_P12_BASE64" | base64 -D > "$sign_dir/certificate.p12"
printf '%s' "$IOS_PROFILE_BASE64" | base64 -D > "$sign_dir/profile.mobileprovision"
printf '%s' "$ASC_PRIVATE_KEY_BASE64" | base64 -D > "$sign_dir/AuthKey_${ASC_KEY_ID}.p8"
security create-keychain -p "$keychain_password" "$keychain"
security set-keychain-settings -lut 21600 "$keychain"
security unlock-keychain -p "$keychain_password" "$keychain"
security import "$sign_dir/certificate.p12" -f pkcs12 -k "$keychain" -P "$IOS_P12_PASSWORD" -T /usr/bin/codesign
security set-key-partition-list -S apple-tool:,apple: -s -k "$keychain_password" "$keychain" >/dev/null
security list-keychains -d user -s "$keychain" "$HOME/Library/Keychains/login.keychain-db"
security cms -D -i "$sign_dir/profile.mobileprovision" > "$sign_dir/profile.plist"
plist() { /usr/libexec/PlistBuddy -c "Print :$1" "$sign_dir/profile.plist"; }
team=$(plist 'TeamIdentifier:0')
uuid=$(plist UUID)
bundle_id=${IOS_BUNDLE_ID:-vn.ihome.crm}
[[ "$team" =~ ^[A-Z0-9]{10}$ && "$uuid" =~ ^[[:xdigit:]-]{36}$ ]]
[[ "$bundle_id" =~ ^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$ ]]
[[ "$(plist 'Entitlements:application-identifier')" == "$(plist 'ApplicationIdentifierPrefix:0').$bundle_id" ]]
[[ "$(plist 'Entitlements:get-task-allow')" == false ]]
if plist ProvisionedDevices >/dev/null 2>&1 || plist ProvisionsAllDevices >/dev/null 2>&1; then
  echo 'Select an App Store Connect distribution profile.' >&2; exit 1
fi
profiles="$HOME/Library/Developer/Xcode/UserData/Provisioning Profiles"
mkdir -p "$profiles"
cp "$sign_dir/profile.mobileprovision" "$profiles/$uuid.mobileprovision"

xcodebuild -project mobile/ios/App/App.xcodeproj -scheme App -configuration Release \
  -destination 'generic/platform=iOS' -archivePath "$sign_dir/CRM.xcarchive" \
  DEVELOPMENT_TEAM="$team" PRODUCT_BUNDLE_IDENTIFIER="$bundle_id" \
  CURRENT_PROJECT_VERSION="$GITHUB_RUN_NUMBER.$GITHUB_RUN_ATTEMPT" \
  CODE_SIGN_STYLE=Manual CODE_SIGN_IDENTITY='Apple Distribution' IHOME_SIGN_PROFILE="$uuid" \
  archive -quiet
python3 - "$sign_dir/ExportOptions.plist" "$team" "$uuid" "$bundle_id" <<'PY'
import plistlib, sys
path, team, profile, app = sys.argv[1:]
with open(path, 'wb') as file:
    plistlib.dump(dict(method='app-store-connect', destination='upload', teamID=team,
                       signingStyle='manual', signingCertificate='Apple Distribution',
                       provisioningProfiles={app: profile}, manageAppVersionAndBuildNumber=False,
                       testFlightInternalTestingOnly=True), file)
PY
xcodebuild -exportArchive -archivePath "$sign_dir/CRM.xcarchive" -exportPath "$sign_dir/export" \
  -exportOptionsPlist "$sign_dir/ExportOptions.plist" -authenticationKeyPath "$sign_dir/AuthKey_${ASC_KEY_ID}.p8" \
  -authenticationKeyID "$ASC_KEY_ID" -authenticationKeyIssuerID "$ASC_ISSUER_ID"
