-- Маркировки: клиенты из справочника m-ark.asia. Имя — как «Название» на сайте: по нему сайт находит клиента при вставке
-- («Скопировать для сайта»). Войти под ними нельзя: пароль случайный и нигде не сохранён, адрес-заглушка; вход открывает
-- администратор в «Сотрудниках», задав почту и пароль. Клиент с таким именем уже есть — не добавляется.
INSERT INTO users (email, password_hash, name, role)
SELECT lower(v.name) || '@clients.invalid', '$2a$10$KYcjaIgO37q7An1dmYo0RuWur4/9rkIzxDnfQj9m7FRzwYC3WfqTm', v.name, 'client'
FROM (VALUES ('L001'), ('L044'), ('L577'), ('L714'), ('L999'), ('L1097'), ('L8255'), ('L8950'), ('L8951'), ('L8952'), ('L8953'), ('LS7721'), ('OKSI')) AS v(name)
WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.role = 'client' AND lower(trim(u.name)) = lower(v.name))
ON CONFLICT (email) DO NOTHING;
