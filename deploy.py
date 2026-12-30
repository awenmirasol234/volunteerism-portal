from pathlib import Path
import subprocess

root = Path(__file__).resolve().parent

subprocess.run(["git", "pull", "--ff-only", "origin", "main"], cwd=root, check=True)
subprocess.run(["docker", "compose", "pull"], cwd=root, check=True)
subprocess.run(["docker", "compose", "up", "-d", "--remove-orphans"], cwd=root, check=True)
