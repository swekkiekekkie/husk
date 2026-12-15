R1 through a call: `config` calls `load()` while the module loads, and `load` reads `defaults`; moving `defaults` below `config` is refused, and the message names the call path.
