import { DecimalPipe } from '@angular/common';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import {
  CategoryDto,
  CreateOrderRequest,
  MenuItemDto,
  OrderDto,
  OrderType,
  PaymentAccountDto,
  PaymentStatus,
  PaymentType
} from '../../../core/models/api.models';
import { ApiService } from '../../../core/services/api.service';

export interface EditOrderDialogData {
  orderId: string;
  orderNo: string;
}

interface EditLine {
  menuItemId: string;
  name: string;
  image?: string | null;
  unitPrice: number;
  quantity: number;
}

@Component({
  selector: 'app-edit-order-dialog',
  standalone: true,
  imports: [
    DecimalPipe,
    ReactiveFormsModule,
    MatDialogModule,
    MatButtonModule,
    MatCheckboxModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule
  ],
  templateUrl: './edit-order-dialog.component.html',
  styleUrl: './edit-order-dialog.component.scss'
})
export class EditOrderDialogComponent implements OnInit {
  private readonly fb = inject(FormBuilder);
  private readonly api = inject(ApiService);
  private readonly dialogRef = inject(MatDialogRef<EditOrderDialogComponent, boolean>);
  readonly data = inject<EditOrderDialogData>(MAT_DIALOG_DATA);

  readonly OrderType = OrderType;
  readonly PaymentType = PaymentType;

  readonly loading = signal(true);
  readonly menuLoading = signal(false);
  readonly saving = signal(false);
  readonly error = signal<string | null>(null);
  readonly lines = signal<EditLine[]>([]);
  readonly categories = signal<CategoryDto[]>([]);
  readonly items = signal<MenuItemDto[]>([]);
  readonly selectedCategoryId = signal<string>('');
  readonly onlineAccounts = signal<PaymentAccountDto[]>([]);
  readonly paymentType = signal<PaymentType>(PaymentType.Cash);
  readonly onlineAmountInput = signal('');
  readonly amountPaid = signal(0);
  readonly billing = signal({
    orderType: OrderType.DineIn,
    discount: 0,
    deliveryCharges: 0
  });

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
    deliveryCharges: [0, [Validators.required, Validators.min(0)]],
    remarks: ['']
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

  readonly subtotal = computed(() =>
    this.lines().reduce((sum, line) => sum + line.unitPrice * line.quantity, 0)
  );

  readonly grandTotal = computed(() => {
    const value = this.billing();
    const delivery = value.orderType === OrderType.Delivery ? value.deliveryCharges : 0;
    return Math.max(0, this.subtotal() - value.discount + delivery);
  });

  readonly amountDue = computed(() => Math.max(0, Math.round((this.grandTotal() - this.amountPaid()) * 100) / 100));
  readonly changeDue = computed(() => Math.max(0, Math.round((this.amountPaid() - this.grandTotal()) * 100) / 100));

  ngOnInit(): void {
    this.form.valueChanges.subscribe(() => this.syncBilling());
    this.form.controls.orderType.valueChanges.subscribe(type => {
      this.setDeliveryChargesEnabled(type === OrderType.Delivery);
      if (type !== OrderType.Delivery) {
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
      next: result => this.categories.set(result.items),
      error: () => this.categories.set([])
    });
    this.loadItems();

    this.api.getOrder(this.data.orderId).subscribe({
      next: (order: OrderDto) => {
        this.lines.set(
          order.items.map(i => ({
            menuItemId: i.menuItemId,
            name: i.menuItemName,
            image: i.menuItemImage,
            unitPrice: i.unitPrice,
            quantity: i.quantity
          }))
        );
        const splitOnline =
          order.paymentType === PaymentType.Online &&
          order.cashAmount > 0 &&
          order.onlineAmount > 0;
        this.form.patchValue({
          orderType: order.orderType,
          paymentType: order.paymentType,
          paymentAccountId: order.paymentAccountId ?? '',
          onlineAmount: splitOnline ? String(order.onlineAmount) : '',
          payerName: order.payerName ?? '',
          payerPhone: order.payerPhone ?? '',
          paymentReference: order.paymentReference ?? '',
          verifyLater: order.verifyLater,
          paymentReceived: (order.amountPaid ?? (order.paymentStatus === PaymentStatus.Paid ? order.grandTotal : 0)) >= order.grandTotal
            && (order.amountPaid ?? 0) > 0,
          discount: order.discount,
          deliveryCharges: order.deliveryCharges,
          remarks: order.remarks ?? ''
        });
        this.amountPaid.set(order.amountPaid ?? (order.paymentStatus === PaymentStatus.Paid ? order.grandTotal : 0));
        this.paymentType.set(order.paymentType);
        this.onlineAmountInput.set(splitOnline ? String(order.onlineAmount) : '');
        this.setDeliveryChargesEnabled(order.orderType === OrderType.Delivery);
        this.syncBilling();
        this.loading.set(false);
      },
      error: (err: { error?: { detail?: string } }) => {
        this.loading.set(false);
        this.error.set(err?.error?.detail ?? 'Failed to load order.');
      }
    });
  }

  selectCategory(categoryId: string): void {
    this.selectedCategoryId.set(categoryId);
    this.loadItems();
  }

  loadItems(): void {
    this.menuLoading.set(true);
    const categoryId = this.selectedCategoryId() || null;
    this.api.getPosMenuItems(categoryId).subscribe({
      next: menuItems => {
        this.items.set(menuItems);
        this.menuLoading.set(false);
      },
      error: () => {
        this.items.set([]);
        this.menuLoading.set(false);
      }
    });
  }

  mediaUrl(path?: string | null): string | null {
    return this.api.resolveMediaUrl(path);
  }

  addItem(item: MenuItemDto): void {
    this.lines.update(list => {
      const existing = list.find(l => l.menuItemId === item.id);
      if (existing) {
        return list.map(l =>
          l.menuItemId === item.id ? { ...l, quantity: l.quantity + 1 } : l
        );
      }
      return [
        ...list,
        {
          menuItemId: item.id,
          name: item.name,
          image: item.image,
          unitPrice: item.price,
          quantity: 1
        }
      ];
    });
    this.syncPaymentReceived();
  }

  private setDeliveryChargesEnabled(enabled: boolean): void {
    if (enabled) {
      this.form.controls.deliveryCharges.enable({ emitEvent: false });
    } else {
      this.form.controls.deliveryCharges.disable({ emitEvent: false });
    }
  }

  private syncBilling(): void {
    const value = this.form.getRawValue();
    this.billing.set({
      orderType: value.orderType,
      discount: Number(value.discount || 0),
      deliveryCharges: Number(value.deliveryCharges || 0)
    });
    this.syncPaymentReceived();
  }

  increase(menuItemId: string): void {
    this.lines.update(list =>
      list.map(l => (l.menuItemId === menuItemId ? { ...l, quantity: l.quantity + 1 } : l))
    );
    this.syncPaymentReceived();
  }

  decrease(menuItemId: string): void {
    this.lines.update(list =>
      list
        .map(l => (l.menuItemId === menuItemId ? { ...l, quantity: l.quantity - 1 } : l))
        .filter(l => l.quantity > 0)
    );
    this.syncPaymentReceived();
  }

  remove(menuItemId: string): void {
    this.lines.update(list => list.filter(l => l.menuItemId !== menuItemId));
    this.syncPaymentReceived();
  }

  private syncPaymentReceived(): void {
    if (this.amountDue() > 0) {
      this.form.controls.paymentReceived.setValue(false, { emitEvent: false });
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

  cancel(): void {
    this.dialogRef.close(false);
  }

  save(): void {
    if (this.lines().length === 0) {
      this.error.set('At least one item is required.');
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
    const rawAmount = String(value.onlineAmount ?? '').trim();
    const onlineAmount = value.paymentType === PaymentType.Online && rawAmount ? Number(rawAmount) : null;
    if (onlineAmount != null && (!Number.isFinite(onlineAmount) || onlineAmount <= 0 || onlineAmount > this.grandTotal())) {
      this.error.set('Online amount must be greater than 0 and cannot exceed the bill total.');
      return;
    }

    const body: CreateOrderRequest = {
      orderType: value.orderType,
      paymentType: value.paymentType,
      paymentStatus: value.paymentReceived ? PaymentStatus.Paid : PaymentStatus.Pending,
      discount: Number(value.discount || 0),
      tax: 0,
      deliveryCharges: value.orderType === OrderType.Delivery ? Number(value.deliveryCharges || 0) : 0,
      remarks: value.remarks || null,
      paymentAccountId: value.paymentType === PaymentType.Online ? value.paymentAccountId || null : null,
      onlineAmount,
      payerName: value.paymentType === PaymentType.Online ? value.payerName.trim() || null : null,
      payerPhone: value.paymentType === PaymentType.Online ? value.payerPhone.trim() || null : null,
      paymentReference: value.paymentType === PaymentType.Online ? value.paymentReference.trim() || null : null,
      verifyLater: value.paymentType === PaymentType.Online ? value.verifyLater : false,
      items: this.lines().map(line => ({
        menuItemId: line.menuItemId,
        quantity: line.quantity,
        discount: 0
      }))
    };

    this.saving.set(true);
    this.error.set(null);
    this.api.updateOrder(this.data.orderId, body).subscribe({
      next: () => {
        this.saving.set(false);
        this.dialogRef.close(true);
      },
      error: (err: { error?: { detail?: string } }) => {
        this.saving.set(false);
        this.error.set(err?.error?.detail ?? 'Failed to update order.');
      }
    });
  }
}
