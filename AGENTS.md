# Workspace conventions

- On Windows, invoke Git Bash directly (`C:/PROGRA~1/Git/bin/bash.exe -lc '...'`). Do not launch Bash through PowerShell syntax.
- Use Vite's development server for frontend development, with cross-origin requests to the Go backend.
- Use the shared custom `frontend/src/Select.tsx` for dropdown menus, never native `<select>` controls. Keep menus compact and consistent with the workbench theme. Support normal click selection, keyboard navigation, and pressing the trigger then sliding to an option and releasing to select.
- Use segmented buttons for small, frequently switched choices such as analyzer channel and Log/Linear.
- Preserve user-configurable choices across refreshes. Avoid animations, transitions, and layout shifts.
