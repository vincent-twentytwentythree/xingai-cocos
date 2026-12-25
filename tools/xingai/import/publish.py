"""Install a complete generation before atomically switching the boot pointer."""

from contextlib import contextmanager
from hashlib import sha256
import os
import re
import shutil
import subprocess

from .inputs import check_source_tree
from .package import RESOURCE_ROOT, assemble, sidecar
from .verify import check_meta, verify_generation, verify_package


def source_revision(source):
    result = subprocess.run(["git", "-C", str(source), "rev-parse", "HEAD"], capture_output=True, text=True)
    revision = result.stdout.strip()
    return revision if result.returncode == 0 and re.fullmatch(r"[0-9a-f]{40}(?:[0-9a-f]{24})?", revision) else None


@contextmanager
def import_lock(staging, target):
    # OS locks are released even if the importer is killed with a staged build on disk.
    identifier = sha256(os.fsencode(target.parent.resolve() / target.name)).hexdigest()[:24]
    work = staging / f"import-{identifier}"
    work.mkdir(parents=True, exist_ok=True)
    with (work / "lock").open("a+b") as stream:
        try:
            if os.name == "nt":
                import msvcrt

                stream.seek(0)
                msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl

                fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            raise ValueError(f"An import is already running for {target}") from error
        pending = work / "pending"
        if pending.exists():
            shutil.rmtree(pending)
        pending.mkdir()
        try:
            yield pending
        finally:
            shutil.rmtree(pending)


def install_directory(staged, live, resource):
    if sidecar(live).exists():
        check_meta(live, resource, "directory")
    else:
        os.replace(sidecar(staged), sidecar(live))
    os.replace(staged, live)


def publish(staged, target, boot, inventory):
    generation = boot["generation"]
    if not target.exists():
        install_directory(staged, target, RESOURCE_ROOT)
        return True

    check_meta(target, RESOURCE_ROOT, "directory")
    packages = target / "packages"
    check_meta(packages, f"{RESOURCE_ROOT}/packages", "directory")
    live_generation = packages / generation
    if live_generation.exists():
        verify_generation(target, boot, inventory)
    else:
        install_directory(staged / "packages" / generation, live_generation,
                          f"{RESOURCE_ROOT}/packages/{generation}")

    live_boot = target / "boot.json"
    check_meta(live_boot, f"{RESOURCE_ROOT}/boot.json", "json")
    staged_boot = staged / "boot.json"
    if live_boot.is_file() and live_boot.read_bytes() == staged_boot.read_bytes():
        return False
    # Previous generations remain readable for clients holding their boot index.
    os.replace(staged_boot, live_boot)
    return True


def import_content(source, target, staging, inventory, revision=None):
    source = source.resolve()
    target = target.parent.resolve() / target.name
    staging = staging.resolve()
    if target.is_symlink() or any(path.is_relative_to(source) or source.is_relative_to(path)
                                  for path in (target.resolve(), staging)):
        raise ValueError("Source, Creator output and staging must be separate directories")
    if staging.is_relative_to(target.resolve()) or target.resolve().is_relative_to(staging):
        raise ValueError("Staging must be outside Creator output")
    target.parent.mkdir(parents=True, exist_ok=True)
    revision = revision or source_revision(source)
    with import_lock(staging, target) as pending:
        if pending.stat().st_dev != target.parent.stat().st_dev:
            raise ValueError("Staging and Creator output must be on the same filesystem")
        check_source_tree(source, inventory["files"])
        staged = pending / target.name
        boot = assemble(source, staged, inventory, revision)
        evidence = verify_package(staged, inventory)
        evidence["bootManifestBytes"] = (staged / "boot.json").stat().st_size
        evidence["published"] = publish(staged, target, boot, inventory)
    return evidence
