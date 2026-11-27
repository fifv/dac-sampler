# Workspace conventions

- On Windows, invoke Git Bash directly (`C:/PROGRA~1/Git/bin/bash.exe -lc '...'`). Do not launch Bash through PowerShell syntax.
- Use Vite's development server for frontend development, with cross-origin requests to the Go backend.
- Use the shared custom `frontend/src/Select.tsx` for dropdown menus, never native `<select>` controls. Keep menus compact and consistent with the workbench theme. Support normal click selection, keyboard navigation, and pressing the trigger then sliding to an option and releasing to select.
- Use segmented buttons for small, frequently switched choices such as analyzer channel and Log/Linear.
- Use the shared custom `frontend/src/Slider.tsx` for every slider, never native `<input type="range">` controls. Keep tracks/thumbs compact and themed; support pointer/touch dragging, keyboard access, Shift for fine steps, and Alt for 5× steps. Do not change slider values on wheel scrolling.
- Preserve user-configurable choices across refreshes. Avoid animations, transitions, and layout shifts.
- Prioritize immediate remote-control feedback and state delivery over minimizing trusted-LAN traffic. Send the first edit immediately; coalesce only unsent slider edits to avoid a backlog.
