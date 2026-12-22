-- Только с адресом-заглушкой (вход не открывали) и не выбранные ни в одном заказе: остальными уже пользуются.
DELETE FROM users u WHERE u.role = 'client' AND u.email LIKE '%@clients.invalid'
  AND NOT EXISTS (SELECT 1 FROM marking_files f WHERE f.client_id = u.id OR f.created_by = u.id);
