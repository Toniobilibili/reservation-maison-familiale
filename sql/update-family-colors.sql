-- Uniformise les couleurs NGUYEN et PUGNET dans une base deja configuree.
update public.family_settings
set bg_color = '#fef08a',
    border_color = '#ca8a04',
    text_color = '#713f12',
    updated_at = now()
where family = 'NGUYEN';

update public.family_settings
set bg_color = '#ffedd5',
    border_color = '#f97316',
    text_color = '#9a3412',
    updated_at = now()
where family = 'PUGNET';

update public.family_settings
set bg_color = '#ede9fe',
    border_color = '#6d28d9',
    text_color = '#4c1d95',
    updated_at = now()
where family = 'PLAGNOL';
