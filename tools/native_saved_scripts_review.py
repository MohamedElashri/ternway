"""Run a saved shell script from Files over the native app's SSH transport."""


def run(h, server_id):
    click, wait, read, invoke = (h[key] for key in ('click', 'wait', 'read', 'invoke'))
    folder = h['fixture_root'] / 'files' / 'script-inputs'
    folder.mkdir(parents=True)
    filenames = ["'quote and λ'.txt", "two words.txt"]
    for name in filenames:
        (folder / name).write_text('fixture')

    h['select_server_view']('commands')
    click('[data-action="new-command"]')
    form = '[data-form="command"]'
    name = 'Native argument probe'
    command = """printf '%s\\n' "$@"
printf 'fixture diagnostics\\n' >&2
exit 7"""
    h['type_into'](f'{form} [name="name"]', name)
    h['execute']('''
        const input = document.querySelector(arguments[0]);
        input.value = arguments[1];
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
    ''', f'{form} [name="command"]', command)
    h['type_into'](f'{form} [name="parameters"]', 'Comment')
    click(f'{form} label:has([name="acceptsPaths"])')
    click(f'{form} .button-primary')
    wait(lambda: read("return document.querySelector('.command-list')?.textContent.includes(arguments[0]);", name),
         'path script saved through the native editor')
    script = next(item for item in invoke('get_saved_commands', serverId=server_id) if item['name'] == name)
    assert script['command'] == command and script['acceptsPaths'] and script['parameters'] == ['Comment']
    try:
        # Commands directs path scripts to Files. Open a directory, then open
        # the file-row action and add a second path in the run dialog.
        click(f'[data-command-run="{script["id"]}"]')
        run_form = '[data-form="script-run"]'
        wait(lambda: h['shown'](run_form), 'path script opens the Files run dialog')
        click(f'{run_form} [data-action="close-modal"]')
        click('[data-file-path="/script-inputs"].file-name-button')
        wait(lambda: h['shown']('[data-table-path="/script-inputs"]'), 'script inputs listed by SFTP')
        click('[aria-label="Actions for two words.txt"]')
        click('.workspace-menu [data-action="run-file-script"]')
        wait(lambda: h['shown'](run_form), 'file row opens script dialog')
        assert read("return [...document.querySelectorAll('[name=scriptPath]:checked')].map(element => element.value);") == ['/script-inputs/two words.txt']
        click(f'''{run_form} .script-path-list label:has(input[value$="/{filenames[0]}"])''')
        assert read("return document.querySelector('[data-script-selection]').textContent;") == '2 paths selected'
        selected = read("return [...document.querySelectorAll('[name=scriptPath]:checked')].map(element => element.value);")
        assert set(selected) == {f'/script-inputs/{file}' for file in filenames}
        value = "literal $(printf ignored); ' λ"
        h['type_into'](f'{run_form} [name="scriptArgument"]', value)
        click(f'{run_form} button[type="submit"]')
        wait(lambda: read("""
            const output = document.querySelector('[data-command-results]');
            return output?.textContent.includes('exit 7') && output.querySelector('pre')?.textContent === arguments[0];
        """, f"{value}\n" + ''.join(f'{path}\n' for path in selected) + '\nfixture diagnostics\n'),
             'script output preserves argument order, stderr and nonzero exit status')
        h['check']('native script editor and Files selection pass literal arguments over SSH')
    finally:
        invoke('delete_saved_command', id=script['id'])
    click('.breadcrumbs [data-file-path="/"]')
    wait(lambda: h['shown']('[data-table-path="/"]'), 'return to root after the Files script')
    for file in folder.iterdir():
        file.unlink()
    folder.rmdir()
    h['select_server_view']('terminal')
