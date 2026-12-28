"""Profile hook for Hermes 0.22.2. Only use the plugin Hermes already enabled."""
import importlib
import logging
from pathlib import Path

_PLUGIN = "ihome-owner-reminders"


async def handle(event_type, context):
    if event_type != "gateway:startup":
        return
    try:
        from gateway.run import _gateway_runner_ref
        from hermes_cli.plugins import get_plugin_manager
        from hermes_constants import get_hermes_home, profile_name_for_home

        home = Path(get_hermes_home())
        if profile_name_for_home(home) != "owner":
            return
        runner = _gateway_runner_ref()
        loaded = get_plugin_manager()._plugins.get(_PLUGIN)
        if not runner or not loaded or not loaded.enabled or loaded.module is None:
            return
        package = loaded.module
        if Path(package.__file__) != home / "plugins" / _PLUGIN / "__init__.py":
            return
        importlib.import_module(".zalo", package=package.__name__).start(runner, home)
    except Exception:
        # The gateway's hook registry otherwise prints arbitrary exception text.
        logging.getLogger(__name__).error("Không thể khởi động kênh nhắc việc riêng.")
