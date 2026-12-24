#!/bin/zsh
# Apply the MiFox changes onto the Firefox clone before a build.
set -euo pipefail

changes=${0:A:h}
firefox=${changes:h}/firefox

if [[ ! -f ${changes}/update_branding.py ]]; then
  print -u2 "update_branding.py was not found in ${changes}"
  exit 1
fi
if [[ ! -d ${firefox}/browser ]]; then
  print -u2 "Firefox clone was not found at ${firefox}"
  exit 1
fi

python3 ${changes}/update_branding.py ${firefox}
