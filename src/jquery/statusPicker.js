import $ from 'jquery';

export function mountStatusPicker(root, { colors, statusTag, escape }) {
  const $root = $(root);
  const $button = $root.find('#pstat');
  const $menu = $root.find('#pstatMenu');
  const statuses = Object.keys(colors);

  function render(value = 'Pending') {
    const selected = Object.hasOwn(colors, value) ? value : 'Pending';
    $button.val(selected);
    $button.find('.status-current').html(`<span ${statusTag(selected)}>${escape(selected)}</span>`);
    $menu.html(statuses.map(status =>
      `<button type="button" class="status-option" role="menuitemradio" aria-checked="${status === selected}" data-status="${escape(status)}"><span class="tag" style="--h:${colors[status]}">${escape(status)}</span></button>`
    ).join(''));
  }

  function close(returnFocus = false) {
    $menu.prop('hidden', true);
    $button.attr('aria-expanded', 'false');
    if (returnFocus) $button.trigger('focus');
  }

  function open() {
    $menu.prop('hidden', false);
    $button.attr('aria-expanded', 'true');
    $menu.find('[aria-checked=true]').trigger('focus');
  }

  $root.on('click.dashboardStatus', '#pstat', () => {
    if ($menu.prop('hidden')) open();
    else close();
  });
  $root.on('keydown.dashboardStatus', '#pstat', event => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      open();
    } else if (event.key === 'Escape') {
      close();
    }
  });
  $root.on('click.dashboardStatus', '#pstatMenu [data-status]', function () {
    render($(this).data('status'));
    close(true);
  });
  $root.on('keydown.dashboardStatus', '#pstatMenu', event => {
    const $options = $menu.find('[data-status]');
    const index = $options.index(event.target);
    if (event.key === 'Escape') {
      event.preventDefault();
      close(true);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      $options.eq((index + (event.key === 'ArrowDown' ? 1 : -1) + $options.length) % $options.length).trigger('focus');
    } else if (event.key === 'Home') {
      event.preventDefault();
      $options.first().trigger('focus');
    } else if (event.key === 'End') {
      event.preventDefault();
      $options.last().trigger('focus');
    }
  });
  $root.on('click.dashboardStatus', event => {
    if (!$(event.target).closest('.status-picker').length) close();
  });

  render();
  return {
    set: render,
    destroy: () => $root.off('.dashboardStatus')
  };
}
