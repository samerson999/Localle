import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { E2E_EMAIL, E2E_SENHA } from './usuario';

// Odômetro único (08/12/2026): a ficha do ativo mostra o odômetro do servidor, a leitura pendente (salto de km) que o
// gestor aceita, e a correção do gestor com motivo. O "Precisa de você" leva até a leitura. Dados semeados por
// apps/api/scripts/e2e-odometro.mjs.

const CARGA = { timeout: 30_000 };
const script = (acao: 'preparar' | 'limpar', tag: string) =>
  execFileSync(process.execPath, ['scripts/e2e-odometro.mjs', acao, tag], { cwd: '../api', encoding: 'utf8' });

test.describe('odômetro único na ficha do ativo', () => {
  test.describe.configure({ mode: 'serial', timeout: 150_000 });
  let tag: string;
  let dados: { assetId: string; placa: string };

  test.beforeEach(async ({ page }) => {
    tag = randomBytes(5).toString('hex');
    dados = JSON.parse(script('preparar', tag));
    await page.goto('/#/login');
    await page.getByPlaceholder('voce@empresa.com.br').fill(E2E_EMAIL);
    await page.getByPlaceholder('Sua senha').fill(E2E_SENHA);
    await page.getByRole('button', { name: 'Acessar plataforma' }).click();
    await expect(page).not.toHaveURL(/#\/login/, CARGA);
  });

  test.afterEach(() => {
    script('limpar', tag);
  });

  test('leitura pendente aparece no Precisa de você e, aceita, vira o odômetro', async ({ page }) => {
    await page.goto('/#/precisa-de-voce');
    const item = page.getByText(`Conferir km · ${dados.placa}`).filter({ visible: true }).first();
    await expect(item).toBeVisible({ timeout: 90_000 });
    await item.click();

    const odo = page.getByTestId('odometro-ativo');
    await expect(odo).toBeVisible(CARGA);
    await expect(odo.getByText(/100\.000(,0)? km/).first()).toBeVisible();
    await expect(odo.getByText('Leituras para conferir')).toBeVisible();
    await odo.getByRole('button', { name: 'Aceitar' }).click();
    await expect(odo.getByText('Leituras para conferir')).toBeHidden(CARGA);
    await expect(odo.getByText(/180\.000(,0)? km/).first()).toBeVisible(CARGA);
  });

  test('o gestor corrige o km com motivo e a correção entra no histórico', async ({ page }) => {
    await page.goto(`/#/ativos?ativo=lc_${dados.assetId}&ficha=operacao`);
    const odo = page.getByTestId('odometro-ativo');
    await expect(odo).toBeVisible({ timeout: 90_000 });
    await odo.getByLabel('Km do painel').fill('99500');
    await expect(odo.getByRole('button', { name: 'Gravar km' })).toBeDisabled();
    await odo.getByLabel('Motivo da correção').fill('painel trocado na oficina');
    await odo.getByRole('button', { name: 'Gravar km' }).click();
    await expect(odo.getByText(/Correção do gestor em .* com 99\.500 km/)).toBeVisible(CARGA);
    await expect(odo.getByText('painel trocado na oficina').filter({ visible: true }).first()).toBeVisible();
  });
});
