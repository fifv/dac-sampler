#!/usr/bin/env python3
"""Regenerate the board code using STM32CubeMX's command-line script mode."""
import argparse
import os
from pathlib import Path
import subprocess


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cubemx-dir', default=os.environ.get('CUBEMX_DIR', 'D:/usr/ST/STM32CubeMX'))
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    cubemx = Path(args.cubemx_dir).resolve()
    java = cubemx / 'jre/bin/java.exe'
    executable = cubemx / 'STM32CubeMX.exe'
    if not java.is_file() or not executable.is_file():
        parser.error('Set --cubemx-dir (or CUBEMX_DIR) to the STM32CubeMX installation')
    build = root / 'build'
    build.mkdir(exist_ok=True)
    script = build / 'generate.txt'
    script.write_text(
        f'config load "{root.as_posix()}/dac-sampler.ioc"\n'
        f'project generate "{root.as_posix()}"\n'
        f'config save "{root.as_posix()}/dac-sampler.ioc"\n'
        'exit\n', encoding='utf-8')
    log = build / 'cubemx-generate.log'
    print(f'Generating with CubeMX; log: {log}', flush=True)
    with log.open('w', encoding='utf-8') as output:
        result = subprocess.run([str(java), '-jar', str(executable), '-q', str(script)],
                                cwd=root, stdout=output, stderr=subprocess.STDOUT, timeout=300)
    output = log.read_text(encoding='utf-8', errors='replace')
    if (result.returncode or '\nKO' in output or 'Exception in thread' in output
            or 'Bye bye' not in output or 'Time for Generating toolchain IDE Files' not in output):
        raise SystemExit(f'CubeMX failed; inspect {log}')
    diagnostics = sum('[ERROR]' in line or 'OptionalMessage_ERROR' in line for line in output.splitlines())
    if diagnostics:
        print(f'CubeMX reported {diagnostics} diagnostic lines; inspect {log}. A firmware build is still required.')
    # Guard the application boundary against accidental loss during regeneration.
    for name, markers in {
        'Core/Src/app_freertos.c': ['initRtos();', 'appMain();'],
        'Core/Src/sai.c': ['SAI_MODESLAVE_RX', 'SAI_DATASIZE_24', 'SAI_SLOTSIZE_32B'],
    }.items():
        text = (root / name).read_text()
        if any(marker not in text for marker in markers):
            raise SystemExit(f'Application USER CODE hook missing in {name}; restore it before building')
    # TinyUSB owns the USB controller, not the generated HAL PCD wrapper.
    if 'MX_USB_OTG_FS_PCD_Init();' in (root / 'Core/Src/main.c').read_text():
        raise SystemExit('Disable the generated USB PCD init call in CubeMX Advanced Settings; TinyUSB owns USB')
    interrupts = (root / 'Core/Src/stm32u5xx_it.c').read_text()
    for handler in ['OTG_FS_IRQHandler', 'SAI1_IRQHandler', 'GPDMA1_Channel2_IRQHandler']:
        if f'void {handler}(' in interrupts:
            raise SystemExit(f'Duplicate {handler}: this interrupt is owned by App/Src')
    if not (root / 'Vendor/tinyusb/src/tusb.c').is_file():
        raise SystemExit('Vendored TinyUSB source is missing')
    print('Generation complete. Build with cmake --preset Debug && cmake --build --preset Debug.')


if __name__ == '__main__':
    main()
