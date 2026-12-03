"""Read-only inventory before starting a cloud game worker."""
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess

def memory_available():
    try:
        for line in Path("/proc/meminfo").read_text().splitlines():
            if line.startswith("MemAvailable:"):
                return int(line.split()[1]) * 1024
    except (OSError, ValueError):
        pass
    return None

result = {
    "architecture": platform.machine(),
    "cpus": os.cpu_count(),
    "availableMemoryBytes": memory_available(),
    "freeDiskBytes": shutil.disk_usage(".").free,
    "dockerInstalled": bool(shutil.which("docker")),
}
if result["dockerInstalled"]:
    completed = subprocess.run(["docker", "info", "--format", "{{json .ServerVersion}}"],
                               capture_output=True, text=True, timeout=15, check=False)
    result["dockerAvailable"] = completed.returncode == 0
    result["dockerVersion"] = completed.stdout.strip() if completed.returncode == 0 else None
print(json.dumps(result, indent=2))
