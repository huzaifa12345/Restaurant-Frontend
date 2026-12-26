import { DatePipe, DecimalPipe } from '@angular/common';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { AuthService } from '../../core/services/auth.service';
import { ApiService } from '../../core/services/api.service';
import {
  CategoryDto,
  CollectionStatus,
  CreateOrderRequest,
  InvoiceDto,
  MenuItemDto,
  OrderStatus,
  OrderSummaryDto,
  OrderType,
  PaymentAccountDto,
  PaymentStatus,
  PaymentType
} from '../../core/models/api.models';
import { EditOrderDialogComponent } from './edit-order-dialog/edit-order-dialog.component';

type PosTab = 'billing' | 'orders';
type ReceiptCopy = 'customer' | 'restaurant' | 'both';

interface CartLine {
  menuItemId: string;
  name: string;
  image?: string | null;
  unitPrice: number;
  quantity: number;
}

interface BillingState {
  orderType: OrderType;
  discount: number;
  tax: number;
  deliveryCharges: number;
}

@Component({
  selector: 'app-pos',
  standalone: true,
  imports: [
    DatePipe,
    DecimalPipe,
    ReactiveFormsModule,
    MatButtonModule,
    MatCheckboxModule,
    MatDialogModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule
  ],
  templateUrl: './pos.component.html',
  styleUrl: './pos.component.scss'
})
export class PosComponent implements OnInit {
  private readonly fb = inject(FormBuilder);
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly dialog = inject(MatDialog);

  readonly OrderType = OrderType;
  readonly PaymentType = PaymentType;
  readonly OrderStatus = OrderStatus;
  readonly CollectionStatus = CollectionStatus;
  readonly PaymentStatus = PaymentStatus;

  readonly activeTab = signal<PosTab>('billing');
  readonly categories = signal<CategoryDto[]>([]);
  readonly items = signal<MenuItemDto[]>([]);
  readonly selectedCategoryId = signal<string>('');
  readonly cart = signal<CartLine[]>([]);
  readonly loading = signal(false);
  readonly saving = signal(false);
  readonly actingOrderId = signal<string | null>(null);
  readonly error = signal<string | null>(null);
  readonly message = signal<string | null>(null);
  readonly invoice = signal<InvoiceDto | null>(null);
  readonly receiptCopy = signal<ReceiptCopy | null>(null);
  readonly silentPrint = signal(false);
  readonly orders = signal<OrderSummaryDto[]>([]);
  readonly onlineAccounts = signal<PaymentAccountDto[]>([]);
  readonly paymentType = signal<PaymentType>(PaymentType.Cash);
  readonly onlineAmountInput = signal<string>('');
  readonly billing = signal<BillingState>({
    orderType: OrderType.DineIn,
    discount: 0,
    tax: 0,
    deliveryCharges: 0
  });

  readonly canViewOrders = computed(() => this.auth.hasPermission('Orders.View'));
  readonly canComplete = computed(() => this.auth.hasPermission('Orders.Update'));
  readonly canCancel = computed(() => this.auth.hasPermission('Orders.Cancel'));

  readonly paymentFilter = signal<'all' | 'unpaid' | 'paid'>('all');

  readonly pendingOrders = computed(() =>
    this.orders().filter(o => o.orderStatus === OrderStatus.Pending)
  );

  readonly unpaidPendingOrders = computed(() =>
    this.pendingOrders().filter(o => this.amountDue(o) > 0)
  );

  readonly unpaidPendingTotal = computed(() =>
    this.unpaidPendingOrders().reduce((sum, order) => sum + this.amountDue(order), 0)
  );

  readonly visiblePendingOrders = computed(() => {
    const filter = this.paymentFilter();
    return this.pendingOrders().filter(order => {
      if (filter === 'unpaid') {
        return this.amountDue(order) > 0;
      }
      if (filter === 'paid') {
        return this.amountDue(order) <= 0 && this.amountPaid(order) > 0;
      }
      return true;
    });
  });

  readonly recentOrders = computed(() =>
    this.orders()
      .filter(o => o.orderStatus !== OrderStatus.Pending)
      .slice(0, 10)
  );

  readonly subtotal = computed(() =>
    this.cart().reduce((sum, line) => sum + line.unitPrice * line.quantity, 0)
  );

  readonly form = this.fb.nonNullable.group({
    orderType: [OrderType.DineIn, Validators.required],
    paymentType: [PaymentType.Cash, Validators.required],
    paymentAccountId: [''],
    onlineAmount: [''],
    payerName: [''],
    payerPhone: [''],
    paymentReference: [''],
    verifyLater: [false],
    paymentReceived: [false],
    discount: [0, [Validators.required, Validators.min(0)]],
    tax: [0], // Tax UI commented out; always 0 for now
    deliveryCharges: [0, [Validators.required, Validators.min(0)]],
    remarks: ['']
  });

  readonly grandTotal = computed(() => {
    const value = this.billing();
    const delivery = value.orderType === OrderType.Delivery ? value.deliveryCharges : 0;
    return Math.max(0, this.subtotal() - value.discount + value.tax + delivery);
  });

  /** Cash tender suggestions: change due if customer pays with next common notes. */
  readonly cashChangeHints = computed(() => {
    const total = Math.round(this.grandTotal() * 100) / 100;
    if (total <= 0) {
      return [];
    }

    const denominations = total > 1000 ? [2000, 5000] : [500, 1000];
    return denominations
      .filter(payWith => payWith > total)
      .map(payWith => ({
        payWith,
        remaining: Math.round((payWith - total) * 100) / 100
      }));
  });

  readonly isOnlinePayment = computed(() => this.paymentType() === PaymentType.Online);

  readonly splitHint = computed(() => {
    if (!this.isOnlinePayment()) {
      return null;
    }
    const raw = this.onlineAmountInput().trim();
    if (!raw) {
      return null;
    }
    const online = Number(raw);
    const total = this.grandTotal();
    if (!Number.isFinite(online) || online <= 0) {
      return null;
    }
    const cash = Math.max(0, Math.round((total - online) * 100) / 100);
    return `Online ${online.toFixed(online % 1 === 0 ? 0 : 2)} + Cash ${cash.toFixed(cash % 1 === 0 ? 0 : 2)}`;
  });

  readonly cashChangeHintText = computed(() => {
    if (this.paymentType() !== PaymentType.Cash) {
      return null;
    }
    const hints = this.cashChangeHints();
    if (!hints.length) {
      return null;
    }

    const parts = hints.map(
      h => `${h.remaining.toFixed(h.remaining % 1 === 0 ? 0 : 2)} if ${h.payWith}`
    );
    return `remaining: ${parts.join(', ')}`;
  });

  ngOnInit(): void {
    this.form.valueChanges.subscribe(() => this.syncBilling());
    this.form.controls.orderType.valueChanges.subscribe(type => {
      if (type === OrderType.Delivery) {
        this.form.controls.deliveryCharges.enable({ emitEvent: false });
      } else {
        this.form.controls.deliveryCharges.disable({ emitEvent: false });
        this.form.patchValue({ deliveryCharges: 0 }, { emitEvent: false });
      }
      this.syncBilling();
    });
    this.form.controls.deliveryCharges.disable({ emitEvent: false });
    this.form.controls.paymentType.valueChanges.subscribe(type => {
      this.paymentType.set(type);
      if (type === PaymentType.Online) {
        this.ensureDefaultOnlineAccount();
      }
    });
    this.form.controls.onlineAmount.valueChanges.subscribe(value => this.onlineAmountInput.set(String(value ?? '')));

    this.api.getPaymentAccounts(true, true).subscribe({
      next: accounts => {
        this.onlineAccounts.set(accounts);
        this.ensureDefaultOnlineAccount();
      },
      error: () => this.onlineAccounts.set([])
    });

    this.api.getCategories({ activeOnly: true, page: 1, pageSize: 100 }).subscribe({
      next: result => {
        this.categories.set(result.items);
        this.loadItems();
      },
      error: (err: { error?: { detail?: string } }) =>
        this.error.set(err?.error?.detail ?? 'Failed to load categories.')
    });

    if (this.canViewOrders()) {
      this.reloadOrders();
    }
  }

  setTab(tab: PosTab): void {
    this.activeTab.set(tab);
    this.error.set(null);
    if (tab === 'orders' && this.canViewOrders()) {
      this.reloadOrders();
    }
  }

  private syncBilling(): void {
    const value = this.form.getRawValue();
    this.billing.set({
      orderType: value.orderType,
      discount: Number(value.discount || 0),
      tax: 0, // Tax UI commented out; always 0 for now
      deliveryCharges: Number(value.deliveryCharges || 0)
    });
  }

  selectCategory(categoryId: string): void {
    this.selectedCategoryId.set(categoryId);
    this.loadItems();
  }

  loadItems(): void {
    this.loading.set(true);
    this.error.set(null);
    const categoryId = this.selectedCategoryId() || null;
    this.api.getPosMenuItems(categoryId).subscribe({
      next: items => {
        this.items.set(items);
        this.loading.set(false);
      },
      error: (err: { error?: { detail?: string } }) => {
        this.loading.set(false);
        this.error.set(err?.error?.detail ?? 'Failed to load menu items.');
      }
    });
  }

  mediaUrl(path?: string | null): string | null {
    return this.api.resolveMediaUrl(path);
  }

  addItem(item: MenuItemDto): void {
    this.cart.update(lines => {
      const existing = lines.find(l => l.menuItemId === item.id);
      if (existing) {
        return lines.map(l =>
          l.menuItemId === item.id ? { ...l, quantity: l.quantity + 1 } : l
        );
      }
      return [
        ...lines,
        {
          menuItemId: item.id,
          name: item.name,
          image: item.image,
          unitPrice: item.price,
          quantity: 1
        }
      ];
    });
  }

  increase(menuItemId: string): void {
    this.cart.update(lines =>
      lines.map(l => (l.menuItemId === menuItemId ? { ...l, quantity: l.quantity + 1 } : l))
    );
  }

  decrease(menuItemId: string): void {
    this.cart.update(lines =>
      lines
        .map(l => (l.menuItemId === menuItemId ? { ...l, quantity: l.quantity - 1 } : l))
        .filter(l => l.quantity > 0)
    );
  }

  remove(menuItemId: string): void {
    this.cart.update(lines => lines.filter(l => l.menuItemId !== menuItemId));
  }

  clearCart(): void {
    this.cart.set([]);
  }

  orderTypeLabel(type: OrderType): string {
    switch (type) {
      case OrderType.Takeaway:
        return 'Takeaway';
      case OrderType.Delivery:
        return 'Delivery';
      default:
        return 'Dine In';
    }
  }

  paymentTypeLabel(type: PaymentType): string {
    switch (type) {
      case PaymentType.Card:
        return 'Card';
      case PaymentType.Online:
        return 'Online';
      default:
        return 'Cash';
    }
  }

  paymentLine(order: {
    paymentType: PaymentType;
    paymentAccountName?: string | null;
    onlineAmount?: number;
    cashAmount?: number;
  }): string {
    if (order.paymentType === PaymentType.Online) {
      const account = order.paymentAccountName || 'Online';
      if ((order.cashAmount ?? 0) > 0) {
        return `Online · ${account} ${order.onlineAmount ?? 0} + Cash ${order.cashAmount}`;
      }
      return `Online · ${account}`;
    }
    return this.paymentTypeLabel(order.paymentType);
  }

  invoicePaymentLine(inv: InvoiceDto): string {
    return this.paymentLine(inv);
  }

  amountPaid(order: Pick<OrderSummaryDto, 'amountPaid' | 'paymentStatus' | 'grandTotal'>): number {
    if (order.amountPaid != null) {
      return order.amountPaid;
    }
    return order.paymentStatus === PaymentStatus.Paid ? order.grandTotal : 0;
  }

  amountDue(order: Pick<OrderSummaryDto, 'amountDue' | 'amountPaid' | 'paymentStatus' | 'grandTotal'>): number {
    if (order.amountDue != null) {
      return order.amountDue;
    }
    return Math.max(0, order.grandTotal - this.amountPaid(order));
  }

  changeDue(order: Pick<OrderSummaryDto, 'changeDue' | 'amountPaid' | 'paymentStatus' | 'grandTotal'>): number {
    if (order.changeDue != null) {
      return order.changeDue;
    }
    return Math.max(0, this.amountPaid(order) - order.grandTotal);
  }

  paymentStatusLabel(order: OrderSummaryDto): string {
    const due = this.amountDue(order);
    const change = this.changeDue(order);
    if (due > 0 && this.amountPaid(order) > 0) {
      return `Due ${due}`;
    }
    if (change > 0) {
      return `Paid · Change ${change}`;
    }
    return due > 0 ? 'Unpaid' : 'Paid';
  }

  isPaid(order: OrderSummaryDto): boolean {
    return this.amountDue(order) <= 0 && this.amountPaid(order) > 0;
  }

  collectionStatusLabel(status?: CollectionStatus): string {
    switch (status) {
      case CollectionStatus.Claimed:
        return 'Claimed';
      case CollectionStatus.Received:
        return 'Received';
      case CollectionStatus.Missing:
        return 'Missing';
      default:
        return '';
    }
  }

  private ensureDefaultOnlineAccount(): void {
    const accounts = this.onlineAccounts();
    const current = this.form.controls.paymentAccountId.value;
    if (current && accounts.some(a => a.id === current)) {
      return;
    }
    const preferred = accounts.find(a => a.isDefaultOnline) ?? accounts[0];
    if (preferred) {
      this.form.patchValue({ paymentAccountId: preferred.id }, { emitEvent: false });
    }
  }

  private onlineAmountPayload(): number | null {
    const raw = String(this.form.controls.onlineAmount.value ?? '').trim();
    if (!raw) {
      return null;
    }
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
  }

  orderStatusLabel(status: OrderStatus): string {
    switch (status) {
      case OrderStatus.Completed:
        return 'Done';
      case OrderStatus.Cancelled:
        return 'Cancelled';
      default:
        return 'Pending';
    }
  }

  save(): void {
    if (this.cart().length === 0) {
      this.error.set('Add at least one item to the cart.');
      return;
    }

    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }

    const value = this.form.getRawValue();
    if (
      value.paymentType === PaymentType.Online &&
      !this.onlineAccounts().some(a => a.id === value.paymentAccountId)
    ) {
      this.error.set('Select an online payment account.');
      return;
    }

    const onlineAmount = value.paymentType === PaymentType.Online ? this.onlineAmountPayload() : null;
    if (onlineAmount != null && (onlineAmount <= 0 || onlineAmount > this.grandTotal())) {
      this.error.set('Online amount must be greater than 0 and cannot exceed the bill total.');
      return;
    }

    const body: CreateOrderRequest = {
      orderType: value.orderType,
      paymentType: value.paymentType,
      paymentStatus: value.paymentReceived ? PaymentStatus.Paid : PaymentStatus.Pending,
      discount: Number(value.discount || 0),
      tax: 0, // Tax UI commented out; always 0 for now
      deliveryCharges: value.orderType === OrderType.Delivery ? Number(value.deliveryCharges || 0) : 0,
      remarks: value.remarks || null,
      paymentAccountId: value.paymentType === PaymentType.Online ? value.paymentAccountId || null : null,
      onlineAmount,
      payerName: value.paymentType === PaymentType.Online ? value.payerName.trim() || null : null,
      payerPhone: value.paymentType === PaymentType.Online ? value.payerPhone.trim() || null : null,
      paymentReference: value.paymentType === PaymentType.Online ? value.paymentReference.trim() || null : null,
      verifyLater: value.paymentType === PaymentType.Online ? value.verifyLater : false,
      items: this.cart().map(line => ({
        menuItemId: line.menuItemId,
        quantity: line.quantity,
        discount: 0
      }))
    };

    this.saving.set(true);
    this.error.set(null);
    this.message.set(null);
    this.api.createOrder(body).subscribe({
      next: order => {
        this.saving.set(false);
        this.clearCart();
        this.form.patchValue({
          discount: 0,
          tax: 0,
          deliveryCharges: 0,
          remarks: '',
          orderType: OrderType.DineIn,
          paymentType: PaymentType.Cash,
          paymentAccountId: '',
          onlineAmount: '',
          payerName: '',
          payerPhone: '',
          paymentReference: '',
          verifyLater: false,
          paymentReceived: false
        });
        this.paymentType.set(PaymentType.Cash);
        this.onlineAmountInput.set('');
        this.syncBilling();
        this.message.set(`Order ${order.orderNo} saved as Pending.`);
        this.reloadOrders();
        this.setTab('orders');
      },
      error: (err: { error?: { detail?: string } }) => {
        this.saving.set(false);
        this.error.set(err?.error?.detail ?? 'Failed to save order.');
      }
    });
  }

  openEditOrder(order: OrderSummaryDto): void {
    if (!this.canComplete() || order.orderStatus !== OrderStatus.Pending) {
      return;
    }

    this.dialog
      .open(EditOrderDialogComponent, {
        width: 'min(1120px, 96vw)',
        maxWidth: '96vw',
        maxHeight: '92vh',
        panelClass: 'edit-order-dialog-panel',
        data: { orderId: order.id, orderNo: order.orderNo }
      })
      .afterClosed()
      .subscribe(saved => {
        if (saved) {
          this.message.set(`Order ${order.orderNo} updated.`);
          this.reloadOrders();
        }
      });
  }

  markPaid(order: OrderSummaryDto): void {
    if (!this.canComplete() || this.amountDue(order) <= 0 || order.orderStatus === OrderStatus.Cancelled) {
      return;
    }

    this.actingOrderId.set(order.id);
    this.error.set(null);
    this.api.markOrderPaid(order.id).subscribe({
      next: () => {
        this.actingOrderId.set(null);
        this.message.set(`Order ${order.orderNo} marked Paid.`);
        this.reloadOrders();
      },
      error: (err: { error?: { detail?: string } }) => {
        this.actingOrderId.set(null);
        this.error.set(err?.error?.detail ?? 'Failed to mark order paid.');
      }
    });
  }

  giveChange(order: OrderSummaryDto): void {
    if (!this.canComplete() || this.changeDue(order) <= 0 || order.orderStatus === OrderStatus.Cancelled) {
      return;
    }

    this.actingOrderId.set(order.id);
    this.error.set(null);
    this.api.giveOrderChange(order.id).subscribe({
      next: () => {
        this.actingOrderId.set(null);
        this.message.set(`Change given for ${order.orderNo}.`);
        this.reloadOrders();
      },
      error: (err: { error?: { detail?: string } }) => {
        this.actingOrderId.set(null);
        this.error.set(err?.error?.detail ?? 'Failed to record change.');
      }
    });
  }

  markDone(order: OrderSummaryDto): void {
    if (!this.canComplete()) {
      return;
    }

    this.actingOrderId.set(order.id);
    this.error.set(null);
    this.api.completeOrder(order.id).subscribe({
      next: () => {
        this.actingOrderId.set(null);
        this.message.set(`Order ${order.orderNo} marked Completed.`);
        this.reloadOrders();
      },
      error: (err: { error?: { detail?: string } }) => {
        this.actingOrderId.set(null);
        this.error.set(err?.error?.detail ?? 'Failed to complete order.');
      }
    });
  }

  markCancel(order: OrderSummaryDto): void {
    if (!this.canCancel()) {
      return;
    }

    this.actingOrderId.set(order.id);
    this.error.set(null);
    this.api.cancelOrder(order.id).subscribe({
      next: () => {
        this.actingOrderId.set(null);
        this.message.set(`Order ${order.orderNo} cancelled.`);
        this.reloadOrders();
      },
      error: (err: { error?: { detail?: string } }) => {
        this.actingOrderId.set(null);
        this.error.set(err?.error?.detail ?? 'Failed to cancel order.');
      }
    });
  }

  closeInvoice(): void {
    this.invoice.set(null);
    this.receiptCopy.set(null);
    this.silentPrint.set(false);
  }

  printInvoice(): void {
    const cleanup = () => {
      window.removeEventListener('afterprint', cleanup);
      this.closeInvoice();
    };
    window.addEventListener('afterprint', cleanup);
    window.print();
  }

  showReceipt(order: OrderSummaryDto, copy: ReceiptCopy): void {
    this.error.set(null);
    this.api.getInvoice(order.id).subscribe({
      next: invoice => {
        this.silentPrint.set(false);
        this.receiptCopy.set(copy);
        this.invoice.set(invoice);
      },
      error: (err: { error?: { detail?: string } }) =>
        this.error.set(err?.error?.detail ?? 'Failed to load invoice.')
    });
  }

  printReceipt(order: OrderSummaryDto, copy: ReceiptCopy): void {
    this.error.set(null);
    this.actingOrderId.set(order.id);
    this.api.getInvoice(order.id).subscribe({
      next: invoice => {
        this.actingOrderId.set(null);
        this.silentPrint.set(true);
        this.receiptCopy.set(copy);
        this.invoice.set(invoice);
        setTimeout(() => this.printInvoice(), 50);
      },
      error: (err: { error?: { detail?: string } }) => {
        this.actingOrderId.set(null);
        this.error.set(err?.error?.detail ?? 'Failed to load invoice.');
      }
    });
  }

  reloadOrders(): void {
    this.api.getOrders(200).subscribe({
      next: orders => this.orders.set(orders),
      error: () => undefined
    });
  }
}
