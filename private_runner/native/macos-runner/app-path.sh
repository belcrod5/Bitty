# Shared by the installer and restart link. Update an existing Japanese
# installation in place so both commands keep using the same signed app.
runner_app="$HOME/Applications/Bitty Runner.app"
if [[ ! -e "$runner_app" && ! -L "$runner_app" && -d "$HOME/アプリケーション/Bitty Runner.app" ]]; then
  runner_app="$HOME/アプリケーション/Bitty Runner.app"
fi
