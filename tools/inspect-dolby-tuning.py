#!/usr/bin/env python3
"""Read installed Dolby Generic/Default headphone tuning; never change settings.

Outputs selected configuration and binary provenance for the investigation.
No audio is played, no DLL is loaded for execution, and no registry value is written.
"""
import hashlib
import json
from pathlib import Path
import winreg
import xml.etree.ElementTree as ET

store = Path('C:/Windows/System32/DriverStore/FileRepository')
tunings = sorted(store.glob('dax3_ext_rtk.inf_amd64_*/Headphone_Default_Generic_Default_Atmos3.7.xml'))
if not tunings:
    raise SystemExit('No matching installed Dolby headphone tuning file found')
result = {'tuningFiles': [], 'runtime': {}, 'service': {}}
for path in tunings:
    root = ET.parse(path).getroot()
    constants = root.find('constant')
    profiles = []
    for profile in root.findall('.//profile'):
        cp = profile.find('tuning-cp')
        dp = profile.find('tuning-vlldp')
        if cp is None or dp is None:
            continue
        def value(parent, tag):
            node = parent.find(tag)
            return dict(node.attrib) if node is not None else None
        bands = dp.find('audio-optimizer-bands/ch_00')
        raw = [int(x) for x in bands.get('value', '').split(',')]
        profiles.append({'profile': profile.get('type'),
            'intelligentEq': {tag: value(cp, tag) for tag in ['ieq-enable', 'ieq-amount', 'ieq-bands-set']},
            'graphicEq': value(cp, 'graphic-equalizer-enable'),
            'optimizerEnabled': value(dp, 'audio-optimizer-enable'),
            'optimizerRaw': raw, 'optimizerNominalDb': [x / 16 for x in raw]})
    result['tuningFiles'].append({'path': str(path), 'sha256': hashlib.sha256(path.read_bytes()).hexdigest(),
        'endpoint': root.find('endpoint').attrib,
        'constants': {node.tag: dict(node.attrib) for node in constants
                      if node.tag in ['band_20_freq', 'ieq_balanced', 'ieq_detailed', 'ieq_warm']},
        'profiles': profiles})
runtime = Path('C:/ProgramData/Dolby/DAX3/Runtime.xml')
if runtime.exists():
    root = ET.parse(runtime).getroot()
    result['runtime'] = {'path': str(runtime),
        'DolbyEnabled': root.find('DolbyEnabled').get('value'),
        'SelectedMainProfile': root.find('SelectedMainProfile').get('value'),
        'musicOverrides': [node.attrib for node in root.findall(".//ProfileItem[@Name='music']//Setting")]}
with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r'SYSTEM\CurrentControlSet\Services\DolbyDAXAPI') as key:
    service = winreg.QueryValueEx(key, 'ImagePath')[0]
    binary = Path(service.replace('%SystemRoot%', 'C:/Windows')).parent / 'DolbyAPOvlldp.dll'
    result['service'] = {'imagePath': service, 'dspBinary': str(binary),
                         'dspSha256': hashlib.sha256(binary.read_bytes()).hexdigest()}
result['gainScaleEvidence'] = {
    'method': 'Targeted native decompilation plus disassembly; no original source recovered',
    'inspectedBinarySha256': '25b8bc3d72b73e9f862580cf2104b30eb28424644842c25806bf7d3572163ca8',
    'setterRva': '0x1e90', 'enableSetterRva': '0x1ff0', 'parameterUpdateRva': '0x2040',
    'processingRva': '0x3667', 'gainConversionRva': '0x6dd0',
    'integerToInternalScale': 0.000480769231216982,
    'internalToLog2AmplitudeScale': 21.5927734375,
    'nominalDbPerIntegerUnit': 0.0625,
    'limit': 'These RVAs/constants were verified only for the inspected binary hash; other versions may differ.'}
print(json.dumps(result, indent=2))
