import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { E2E_EMAIL, E2E_SENHA } from './usuario';

// Edição de abastecimento (15/12/2026): o lançamento abre preenchido, cancelar não grava, salvar corrige o mesmo
// registro (sem duplicar) e a correção continua lá depois de recarregar. Dados semeados por
// apps/api/scripts/e2e-abastecimento.mjs.

const CARGA = { timeout: 30_000 };
const script = (acao: 'preparar' | 'limpar', tag: string) =>
  execFileSync(process.execPath, ['scripts/e2e-abastecimento.mjs', acao, tag], { cwd: '../api', encoding: 'utf8' });

test.describe('edição de abastecimento', () => {
  test.describe.configure({ mode: 'serial', timeout: 150_000 });
  let tag: string;
  let dados: { placa: string };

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

  // no mobile a tabela vira lista de cartões
  const linha = (page: Page) => page.getByRole('row').or(page.getByRole('listitem')).filter({ hasText: dados.placa });
  const abrir = async (page: Page) => {
    await page.goto('/#/combustivel?tab=lanc');
    await expect(linha(page)).toHaveCount(1, { timeout: 90_000 });
    await linha(page).getByRole('button', { name: /Editar abastecimento/ }).click();
    const modal = page.getByRole('dialog', { name: 'Editar abastecimento' });
    await expect(modal).toBeVisible(CARGA);
    return modal;
  };

  test('abre com os dados gravados; cancelar não altera nada', async ({ page }) => {
    const modal = await abrir(page);
    await expect(modal.getByLabel('Litros')).toHaveValue('100');
    await expect(modal.getByLabel('Valor total (R$)')).toHaveValue('605');
    await expect(modal.getByLabel('Km atual')).toHaveValue('100000');
    await expect(modal.getByLabel('Posto', { exact: true })).toHaveValue('Posto e2e');
    await modal.getByLabel('Litros').fill('1');
    await modal.getByRole('button', { name: 'Cancelar' }).click();
    await expect(modal).toBeHidden();
    await expect(linha(page)).toContainText('100,00');
  });

  test('dado inválido não salva; a correção grava no mesmo lançamento e resiste ao recarregar', async ({ page }) => {
    let modal = await abrir(page);
    await modal.getByLabel('Litros').fill('');
    await expect(modal.getByRole('button', { name: 'Salvar alterações' })).toBeDisabled();
    await modal.getByLabel('Litros').fill('90');
    await modal.getByLabel('Posto', { exact: true }).fill('Posto corrigido');
    await modal.getByRole('button', { name: 'Salvar alterações' }).click();
    await expect(page.getByText('Abastecimento atualizado.').first()).toBeVisible(CARGA);
    await expect(modal).toBeHidden();

    await page.reload();
    await expect(linha(page)).toHaveCount(1, { timeout: 90_000 });
    await expect(linha(page)).toContainText('90,00');
    await expect(linha(page)).toContainText('Posto corrigido');
    modal = await abrir(page);
    await expect(modal.getByLabel('Litros')).toHaveValue('90');
  });
});
